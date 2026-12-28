package cron

import (
	"fmt"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/internal/exposition"
)

// stats is one job's numbers on /metrics, kept by name for the life of the
// process: a counter that went back to zero when a scheduler was made again
// would read, to Prometheus, as a restart
type stats struct {
	mu sync.Mutex
	v  values
}

type values struct {
	ok, failed  int64
	skipped     map[string]int64
	running     int64
	lastSuccess time.Time
	lastTook    time.Duration
	next        time.Time
}

var registry = struct {
	mu   sync.Mutex
	jobs map[string]*stats
}{jobs: map[string]*stats{}}

func statsOf(name string) *stats {
	registry.mu.Lock()
	defer registry.mu.Unlock()
	s := registry.jobs[name]
	if s == nil {
		s = &stats{v: values{skipped: map[string]int64{}}}
		registry.jobs[name] = s
	}
	return s
}

func (s *stats) begin() {
	s.mu.Lock()
	s.v.running++
	s.mu.Unlock()
}

func (s *stats) end(ok bool, took time.Duration, now time.Time) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.v.running--
	s.v.lastTook = took
	if ok {
		s.v.ok++
		s.v.lastSuccess = now
	} else {
		s.v.failed++
	}
}

func (s *stats) skip(reason string, n int) {
	s.mu.Lock()
	s.v.skipped[reason] += int64(n)
	s.mu.Unlock()
}

func (s *stats) setNext(t time.Time) {
	s.mu.Lock()
	s.v.next = t
	s.mu.Unlock()
}

func init() { exposition.Add(write) }

func label(s string) string {
	return strings.NewReplacer(`\`, `\`, `"`, `\"`, "\n", `\n`).Replace(s)
}

func seconds(t time.Time) string {
	if t.IsZero() {
		return "0"
	}
	return strconv.FormatFloat(float64(t.UnixMilli())/1000, 'f', -1, 64)
}

// write is the cron series of /metrics, when there is a job to write them of
func write(b *strings.Builder) {
	registry.mu.Lock()
	names := make([]string, 0, len(registry.jobs))
	for name := range registry.jobs {
		names = append(names, name)
	}
	registry.mu.Unlock()
	if len(names) == 0 {
		return
	}
	sort.Strings(names)
	type row struct {
		name string
		s    values
	}
	rows := make([]row, 0, len(names))
	for _, name := range names {
		s := statsOf(name)
		s.mu.Lock()
		copied := s.v
		copied.skipped = map[string]int64{}
		for k, v := range s.v.skipped {
			copied.skipped[k] = v
		}
		s.mu.Unlock()
		rows = append(rows, row{label(name), copied})
	}
	b.WriteString("# HELP borgo_cron_runs_total runs of a cron job, by how they ended\n# TYPE borgo_cron_runs_total counter\n")
	for _, r := range rows {
		fmt.Fprintf(b, "borgo_cron_runs_total{name=\"%s\",result=\"ok\"} %d\n", r.name, r.s.ok)
		fmt.Fprintf(b, "borgo_cron_runs_total{name=\"%s\",result=\"error\"} %d\n", r.name, r.s.failed)
	}
	b.WriteString("# HELP borgo_cron_skipped_total times of a cron job not run: overlap, the run before still going; missed, passed while nothing could run them\n# TYPE borgo_cron_skipped_total counter\n")
	for _, r := range rows {
		for _, reason := range []string{"missed", "overlap"} {
			fmt.Fprintf(b, "borgo_cron_skipped_total{name=\"%s\",reason=\"%s\"} %d\n", r.name, reason, r.s.skipped[reason])
		}
	}
	b.WriteString("# HELP borgo_cron_running runs of a cron job going on in this process\n# TYPE borgo_cron_running gauge\n")
	for _, r := range rows {
		fmt.Fprintf(b, "borgo_cron_running{name=\"%s\"} %d\n", r.name, r.s.running)
	}
	b.WriteString("# HELP borgo_cron_last_success_timestamp_seconds when a run of a cron job last ended well in this process, 0 for never\n# TYPE borgo_cron_last_success_timestamp_seconds gauge\n")
	for _, r := range rows {
		fmt.Fprintf(b, "borgo_cron_last_success_timestamp_seconds{name=\"%s\"} %s\n", r.name, seconds(r.s.lastSuccess))
	}
	b.WriteString("# HELP borgo_cron_last_duration_seconds how long the last run of a cron job in this process took\n# TYPE borgo_cron_last_duration_seconds gauge\n")
	for _, r := range rows {
		fmt.Fprintf(b, "borgo_cron_last_duration_seconds{name=\"%s\"} %s\n", r.name, strconv.FormatFloat(r.s.lastTook.Seconds(), 'f', -1, 64))
	}
	b.WriteString("# HELP borgo_cron_next_run_timestamp_seconds the next time of a cron job's schedule\n# TYPE borgo_cron_next_run_timestamp_seconds gauge\n")
	for _, r := range rows {
		fmt.Fprintf(b, "borgo_cron_next_run_timestamp_seconds{name=\"%s\"} %s\n", r.name, seconds(r.s.next))
	}
}
