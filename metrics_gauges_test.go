package borgo

import (
	"context"
	"errors"
	"fmt"
	"math"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func wantSeries(t *testing.T, want ...string) {
	t.Helper()
	out := renderGauges()
	for _, w := range want {
		if !strings.Contains(out, w) {
			t.Errorf("/metrics lacks\n%s", w)
		}
	}
}

func TestAGaugeIsReadWhenMetricsAre(t *testing.T) {
	var held atomic.Int64
	NewGauge("test_gauge_held", `held in C:\files`+"\nnow", held.Load)
	held.Store(7)
	wantSeries(t, `# HELP test_gauge_held held in C:\\files now`+"\n# TYPE test_gauge_held gauge\ntest_gauge_held 7\n")
	held.Store(-2)
	wantSeries(t, "\ntest_gauge_held -2\n")
}

func TestGaugesAreLabelled(t *testing.T) {
	NewGauges("test_gauges_waiting", "jobs waiting", "kind", func(context.Context) (map[string]int64, error) {
		return map[string]int64{"mail": 3, `a"b\c` + "\n": 1, "bad\xff": 2, "bad\xfe": 4}, nil
	})
	// two names that are one once written are one series: twice the same is a
	// page Prometheus refuses whole
	wantSeries(t, "# TYPE test_gauges_waiting gauge\n"+
		`test_gauges_waiting{kind="a\"b\\c\n"} 1`+"\n"+
		"test_gauges_waiting{kind=\"bad\uFFFD\"} 6\n"+
		`test_gauges_waiting{kind="mail"} 3`+"\n")
}

func TestGaugesAreBounded(t *testing.T) {
	NewGauges("test_gauges_rooms", "sockets per room", "room", func(context.Context) (map[string]int64, error) {
		rooms := map[string]int64{"other": 5}
		for i := range 1000 {
			rooms[fmt.Sprintf("room-%04d", i)] = int64(i)
		}
		return rooms, nil
	})
	out := renderGauges()
	if n := strings.Count(out, "\ntest_gauges_rooms{"); n != maxGaugeValues {
		t.Errorf("%d series, want %d", n, maxGaugeValues)
	}
	// the largest are named, and the rest are not lost
	if !strings.Contains(out, `test_gauges_rooms{room="room-0999"} 999`+"\n") || strings.Contains(out, "room-0500") {
		t.Error("not the largest that are named")
	}
	rest := 5
	for i := range 1000 - (maxGaugeValues - 1) {
		rest += i
	}
	if want := fmt.Sprintf(`test_gauges_rooms{room="other"} %d`+"\n", rest); strings.Count(out, want) != 1 {
		t.Errorf("lacks %s", want)
	}
}

func TestAGaugeThatFailsTakesNothingWithIt(t *testing.T) {
	defer func(d time.Duration) { gaugeWait = d }(gaugeWait)
	gaugeWait = 100 * time.Millisecond
	release := make(chan struct{})
	var calls atomic.Int32
	var told atomic.Bool
	NewGauge("test_failing_panics", "", func() int64 { panic("x") })
	NewGauges("test_failing_errs", "", "kind", func(context.Context) (map[string]int64, error) {
		return map[string]int64{"a": 1}, errors.New("no database")
	})
	NewGauges("test_failing_slow", "", "kind", func(ctx context.Context) (map[string]int64, error) {
		calls.Add(1)
		<-ctx.Done()
		told.Store(true)
		<-release
		return map[string]int64{"a": 1}, nil
	})
	NewGauge("test_failing_beside", "", func() int64 { return 9 })
	for range 3 {
		began := time.Now()
		out := renderGauges()
		if took := time.Since(began); took > 2*time.Second {
			t.Fatalf("the page took %v", took)
		}
		if !strings.Contains(out, "\ntest_failing_beside 9\n") || !strings.Contains(out, "borgo_go_goroutines ") {
			t.Fatal("a gauge that fails took the others with it")
		}
		// left out whole: a number that is not known is not 0
		for _, name := range []string{"panics", "errs", "slow"} {
			if strings.Contains(out, "test_failing_"+name) {
				t.Errorf("test_failing_%s is written", name)
			}
		}
	}
	if !told.Load() {
		t.Error("the slow one was not told to stop")
	}
	if n := calls.Load(); n != 1 {
		t.Errorf("%d calls of a function that does not return, want the one", n)
	}
	close(release)
	eventuallyTrue(t, func() bool { return renderGauges() != "" && calls.Load() > 1 })
}

// p95 of the delivery lag is asked of the buckets
func TestAHistogramIsWrittenAsPrometheusReadsIt(t *testing.T) {
	lag := NewHistogram("test_lag_seconds", "from stored to delivered", 0.01, 0.1, 1)
	for _, v := range []float64{0.005, 0.01, 0.05, 0.5, 30, math.NaN(), math.Inf(1), math.Inf(-1)} {
		lag.Observe(v)
	}
	wantSeries(t, "# HELP test_lag_seconds from stored to delivered\n# TYPE test_lag_seconds histogram\n"+
		"test_lag_seconds_bucket{le=\"0.01\"} 2\n"+
		"test_lag_seconds_bucket{le=\"0.1\"} 3\n"+
		"test_lag_seconds_bucket{le=\"1\"} 4\n"+
		"test_lag_seconds_bucket{le=\"+Inf\"} 5\n"+
		"test_lag_seconds_sum 30.565\n"+
		"test_lag_seconds_count 5\n")
	if n := testing.AllocsPerRun(100, func() { lag.Observe(0.2) }); n != 0 {
		t.Errorf("Observe allocates %v times", n)
	}
	var all sync.WaitGroup
	for range 8 {
		all.Go(func() {
			for range 1000 {
				lag.Observe(0)
			}
		})
	}
	all.Wait()
	if !strings.Contains(renderGauges(), "test_lag_seconds_count 8106\n") {
		t.Error("observations lost")
	}
}

func TestAMetricMadeWrongPanicsAtStart(t *testing.T) {
	read := func() int64 { return 0 }
	reads := func(context.Context) (map[string]int64, error) { return nil, nil }
	NewHistogram("test_wrong_seconds", "", 1)
	NewCounter("test_wrong_taken_count", "")
	for name, bad := range map[string]func(){
		"twice":                           func() { NewHistogram("test_wrong_seconds", "", 1) },
		"another kind's name":             func() { NewGauge("test_wrong_seconds", "", read) },
		"a histogram's own series":        func() { NewCounter("test_wrong_seconds_bucket", "") },
		"a histogram over a counter":      func() { NewHistogram("test_wrong_taken", "", 1) },
		"borgo's own":                     func() { NewGauge("borgo_mine", "", read) },
		"not a name":                      func() { NewGauges("Jobs-Waiting", "", "kind", reads) },
		"not a label":                     func() { NewGauges("test_wrong_a", "", `kind="x"`, reads) },
		"a label prometheus keeps":        func() { NewGauges("test_wrong_b", "", "__name__", reads) },
		"no function":                     func() { NewGauge("test_wrong_c", "", nil) },
		"no function for the labelled":    func() { NewGauges("test_wrong_d", "", "kind", nil) },
		"no buckets":                      func() { NewHistogram("test_wrong_e", "") },
		"buckets out of order":            func() { NewHistogram("test_wrong_f", "", 1, 0.5) },
		"a bucket twice":                  func() { NewHistogram("test_wrong_g", "", 1, 1) },
		"a bucket that is not a number":   func() { NewHistogram("test_wrong_h", "", math.NaN()) },
		"the bucket of everything, twice": func() { NewHistogram("test_wrong_i", "", 1, math.Inf(1)) },
		"too many":                        func() { NewHistogram("test_wrong_j", "", make([]float64, 1000)...) },
	} {
		func() {
			defer func() {
				if recover() == nil {
					t.Errorf("%s: accepted", name)
				}
			}()
			bad()
		}()
	}
	// and a name refused is not kept
	NewGauge("test_wrong_c", "", read)
}

func BenchmarkHistogramObserve(b *testing.B) {
	h := &Histogram{bounds: []float64{0.005, 0.025, 0.1, 0.5, 1, 5}, counts: make([]int64, 7)}
	b.ReportAllocs()
	for b.Loop() {
		h.Observe(0.07)
	}
}
