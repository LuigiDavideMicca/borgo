package borgo

import (
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// The spans of a trace, sent to an OpenTelemetry collector over OTLP/HTTP
// in its JSON encoding: the standard library and nothing else, so the
// module keeps its one dependency. Off unless BORGO_OTEL_ENDPOINT is set.
//
//	BORGO_OTEL_ENDPOINT  the collector's traces address, as
//	                     http://collector:4318/v1/traces
//	BORGO_OTEL_HEADERS   name=value,... sent with every export (a token);
//	                     values percent-decoded
//	BORGO_OTEL_SERVICE   service.name: "borgo" when unset
//	BORGO_OTEL_SAMPLE    the ratio of new traces recorded, 0 to 1: 1 when unset
//
// Spans are queued in memory and sent in batches every two seconds or 512
// spans; a queue that is full drops the newest and says so in the log once
// a minute. A collector that is down costs a log line, never a request.

type spanKind int

const (
	spanServer spanKind = 2
	spanClient spanKind = 3
)

type spanRecord struct {
	trace        [16]byte
	span, parent [8]byte
	name         string
	kind         spanKind
	start, end   time.Time
	attrs        []spanAttr
	failed       bool
}

type spanAttr struct {
	key   string
	str   string
	num   int64
	isNum bool
}

func strAttr(k, v string) spanAttr { return spanAttr{key: k, str: v} }
func intAttr(k string, v int64) spanAttr {
	return spanAttr{key: k, num: v, isNum: true}
}

type otelExporter struct {
	endpoint string
	headers  http.Header
	service  string
	client   *http.Client
	queue    chan spanRecord
	dropped  atomic.Int64
	flushReq chan chan struct{}
	logf     func(format string, args ...any)
	stop     func()
	done     chan struct{}
}

const (
	otelQueue = 4096
	otelBatch = 512
	otelEvery = 2 * time.Second
)

// the process's exporter, nil when there is none
var tracer struct {
	sync.RWMutex
	exp    *otelExporter
	sample func() bool
}

func activeExporter() *otelExporter {
	tracer.RLock()
	defer tracer.RUnlock()
	return tracer.exp
}

func traceSampler() func() bool {
	tracer.RLock()
	defer tracer.RUnlock()
	return tracer.sample
}

func otelHeaders(raw string) (http.Header, error) {
	h := http.Header{}
	if strings.TrimSpace(raw) == "" {
		return h, nil
	}
	for _, pair := range strings.Split(raw, ",") {
		name, value, ok := strings.Cut(pair, "=")
		name = strings.TrimSpace(name)
		if !ok || name == "" {
			return nil, fmt.Errorf("borgo: BORGO_OTEL_HEADERS: %q is not name=value", pair)
		}
		v, err := url.PathUnescape(strings.TrimSpace(value))
		if err != nil || strings.ContainsAny(v, "\r\n") {
			return nil, fmt.Errorf("borgo: BORGO_OTEL_HEADERS: the value of %q cannot be read", name)
		}
		h.Add(name, v)
	}
	return h, nil
}

// otelFromEnv reads the four variables: nil and no error when the endpoint
// is unset. A value it cannot read refuses the boot
func otelFromEnv() (*otelExporter, func() bool, error) {
	ratio, err := sampleRatio()
	if err != nil {
		return nil, nil, err
	}
	raw := os.Getenv("BORGO_OTEL_ENDPOINT")
	if raw == "" {
		return nil, func() bool { return false }, nil
	}
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.User != nil {
		return nil, nil, fmt.Errorf("borgo: BORGO_OTEL_ENDPOINT: %q is not an http(s) address without credentials", raw)
	}
	headers, err := otelHeaders(os.Getenv("BORGO_OTEL_HEADERS"))
	if err != nil {
		return nil, nil, err
	}
	service := os.Getenv("BORGO_OTEL_SERVICE")
	if service == "" {
		service = "borgo"
	}
	return &otelExporter{endpoint: raw, headers: headers, service: service, client: &http.Client{Timeout: 10 * time.Second}}, newSampler(ratio), nil
}

// startTracing is Serve's: the exporter runs until the last request has
// ended, and then has five seconds for its last batch. Not one of the things
// that stop with the listeners: the requests of the grace have spans too
func startTracing() (func(), error) {
	exp, sample, err := otelFromEnv()
	if err != nil {
		return nil, err
	}
	tracer.Lock()
	tracer.exp, tracer.sample = exp, sample
	tracer.Unlock()
	if exp == nil {
		return func() {}, nil
	}
	exp.start()
	return func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		exp.shutdown(ctx)
		tracer.Lock()
		if tracer.exp == exp {
			tracer.exp = nil
		}
		tracer.Unlock()
	}, nil
}

func (e *otelExporter) start() {
	e.queue = make(chan spanRecord, otelQueue)
	e.flushReq = make(chan chan struct{})
	e.done = make(chan struct{})
	if e.logf == nil {
		e.logf = log.Printf
	}
	quit := make(chan struct{})
	var once sync.Once
	e.stop = func() { once.Do(func() { close(quit) }) }
	go e.run(quit)
}

func (e *otelExporter) record(s spanRecord) {
	select {
	case e.queue <- s:
	default:
		e.dropped.Add(1)
	}
}

func (e *otelExporter) run(quit chan struct{}) {
	defer close(e.done)
	tick := time.NewTicker(otelEvery)
	defer tick.Stop()
	batch := make([]spanRecord, 0, otelBatch)
	var warned time.Time
	sayDropped := func() {
		if n := e.dropped.Swap(0); n > 0 {
			warned = time.Now()
			e.logf("borgo: otel: the span queue was full; %d spans dropped", n)
		}
	}
	send := func() {
		// between two lines the count goes on, for the next one to say
		if time.Since(warned) > time.Minute {
			sayDropped()
		}
		if len(batch) == 0 {
			return
		}
		if err := e.post(batch); err != nil && time.Since(warned) > time.Minute {
			warned = time.Now()
			e.logf("borgo: otel: %d spans not sent: %v", len(batch), err)
		}
		batch = batch[:0]
	}
	drain := func() {
		for {
			select {
			case s := <-e.queue:
				batch = append(batch, s)
				if len(batch) >= otelBatch {
					send()
				}
			default:
				send()
				return
			}
		}
	}
	for {
		select {
		case s := <-e.queue:
			batch = append(batch, s)
			if len(batch) >= otelBatch {
				send()
			}
		case <-tick.C:
			send()
		case ack := <-e.flushReq:
			drain()
			close(ack)
		case <-quit:
			drain()
			sayDropped()
			return
		}
	}
}

// flush sends what is queued, and returns when it has or ctx ends
func (e *otelExporter) flush(ctx context.Context) {
	ack := make(chan struct{})
	select {
	case e.flushReq <- ack:
	case <-ctx.Done():
		return
	case <-e.done:
		return
	}
	select {
	case <-ack:
	case <-ctx.Done():
	}
}

func (e *otelExporter) shutdown(ctx context.Context) {
	e.stop()
	select {
	case <-e.done:
	case <-ctx.Done():
	}
}

// the OTLP JSON shapes, as much of them as borgo writes
type otlpValue struct {
	StringValue *string `json:"stringValue,omitempty"`
	IntValue    *string `json:"intValue,omitempty"`
}

type otlpAttr struct {
	Key   string    `json:"key"`
	Value otlpValue `json:"value"`
}

type otlpSpan struct {
	TraceID           string     `json:"traceId"`
	SpanID            string     `json:"spanId"`
	ParentSpanID      string     `json:"parentSpanId,omitempty"`
	Name              string     `json:"name"`
	Kind              int        `json:"kind"`
	StartTimeUnixNano string     `json:"startTimeUnixNano"`
	EndTimeUnixNano   string     `json:"endTimeUnixNano"`
	Attributes        []otlpAttr `json:"attributes,omitempty"`
	Status            struct {
		Code int `json:"code,omitempty"`
	} `json:"status"`
}

func otlpAttrs(in []spanAttr) []otlpAttr {
	out := make([]otlpAttr, 0, len(in))
	for _, a := range in {
		if a.isNum {
			n := strconv.FormatInt(a.num, 10)
			out = append(out, otlpAttr{Key: a.key, Value: otlpValue{IntValue: &n}})
		} else {
			s := a.str
			out = append(out, otlpAttr{Key: a.key, Value: otlpValue{StringValue: &s}})
		}
	}
	return out
}

func (e *otelExporter) body(batch []spanRecord) ([]byte, error) {
	spans := make([]otlpSpan, 0, len(batch))
	for _, s := range batch {
		o := otlpSpan{
			TraceID:           hex.EncodeToString(s.trace[:]),
			SpanID:            hex.EncodeToString(s.span[:]),
			Name:              s.name,
			Kind:              int(s.kind),
			StartTimeUnixNano: strconv.FormatInt(s.start.UnixNano(), 10),
			EndTimeUnixNano:   strconv.FormatInt(s.end.UnixNano(), 10),
			Attributes:        otlpAttrs(s.attrs),
		}
		if s.parent != [8]byte{} {
			o.ParentSpanID = hex.EncodeToString(s.parent[:])
		}
		if s.failed {
			o.Status.Code = 2 // STATUS_CODE_ERROR
		}
		spans = append(spans, o)
	}
	payload := map[string]any{
		"resourceSpans": []any{map[string]any{
			"resource": map[string]any{"attributes": otlpAttrs([]spanAttr{
				strAttr("service.name", e.service),
				strAttr("telemetry.sdk.name", "borgo"),
				strAttr("telemetry.sdk.language", "go"),
				strAttr("telemetry.sdk.version", Version),
			})},
			"scopeSpans": []any{map[string]any{
				// the name a backend groups borgo's spans under: the same in every
				// major, and not the import path - the version beside it says which
				"scope": map[string]any{"name": borgoRepo, "version": Version},
				"spans": spans,
			}},
		}},
	}
	return json.Marshal(payload)
}

func (e *otelExporter) post(batch []spanRecord) error {
	raw, err := e.body(batch)
	if err != nil {
		return err
	}
	req, err := http.NewRequest(http.MethodPost, e.endpoint, bytes.NewReader(raw))
	if err != nil {
		return err
	}
	for name, values := range e.headers {
		req.Header[name] = values
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := e.client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	io.Copy(io.Discard, io.LimitReader(res.Body, 64<<10))
	if res.StatusCode < 200 || res.StatusCode > 299 {
		return fmt.Errorf("the collector answered %d", res.StatusCode)
	}
	return nil
}

// recordSpan queues a span of a sampled trace, when there is an exporter
func recordSpan(t *traceContext, s spanRecord) {
	if t == nil || !t.sampled {
		return
	}
	if e := activeExporter(); e != nil {
		e.record(s)
	}
}
