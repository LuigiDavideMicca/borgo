package cron

import (
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"
)

// Spec is a parsed schedule: when it runs next, after a given time.
type Spec struct {
	text string
	loc  *time.Location
	// @every: the period, counted from 1970 so that every process agrees
	// on the times without talking
	every time.Duration
	// the five fields, a bit per value
	minute, hour, dom, month, dow uint64
	// a field that starts with *: when one of the two day fields does, the
	// other alone decides; when neither does, either may (Vixie cron's rule)
	domStar, dowStar bool
	// every hour of the day is allowed: the times are counted on the clock
	// that never jumps, so an hourly job runs every hour through a change
	// of the clocks, the repeated hour included
	allHours bool
}

var descriptors = map[string]string{
	"@yearly":   "0 0 1 1 *",
	"@annually": "0 0 1 1 *",
	"@monthly":  "0 0 1 * *",
	"@weekly":   "0 0 * * 0",
	"@daily":    "0 0 * * *",
	"@midnight": "0 0 * * *",
	"@hourly":   "0 * * * *",
}

var monthNames = map[string]int{"JAN": 1, "FEB": 2, "MAR": 3, "APR": 4, "MAY": 5, "JUN": 6, "JUL": 7, "AUG": 8, "SEP": 9, "OCT": 10, "NOV": 11, "DEC": 12}
var dayNames = map[string]int{"SUN": 0, "MON": 1, "TUE": 2, "WED": 3, "THU": 4, "FRI": 5, "SAT": 6}

// Parse reads a schedule: five fields - minute, hour, day of the month,
// month, day of the week - as cron reads them, with lists (1,15), ranges
// (1-5), steps (*/10, 8-18/2), the names of months and days (JAN, MON), and 7
// for Sunday as well as 0; or a shorthand, @hourly, @daily (@midnight),
// @weekly, @monthly, @yearly (@annually); or @every and a duration of a
// second or more, @every 90s. The times are loc's, nil being UTC, unless the
// spec begins with CRON_TZ=Area/City or TZ=Area/City and a space. A schedule
// that never comes - the 30th of February - is refused.
func Parse(spec string, loc *time.Location) (*Spec, error) {
	text := strings.TrimSpace(spec)
	if loc == nil {
		loc = time.UTC
	}
	for _, prefix := range []string{"CRON_TZ=", "TZ="} {
		if rest, ok := strings.CutPrefix(text, prefix); ok {
			name, after, found := strings.Cut(rest, " ")
			if !found {
				return nil, fmt.Errorf("cron: %q: a time zone and then the schedule", spec)
			}
			zone, err := time.LoadLocation(name)
			if err != nil {
				return nil, fmt.Errorf("cron: %q: %w", spec, err)
			}
			loc, text = zone, strings.TrimSpace(after)
			break
		}
	}
	s := &Spec{text: spec, loc: loc}
	if rest, ok := strings.CutPrefix(text, "@every "); ok {
		d, err := time.ParseDuration(strings.TrimSpace(rest))
		if err != nil {
			return nil, fmt.Errorf("cron: %q: %w", spec, err)
		}
		if d < time.Second {
			return nil, fmt.Errorf("cron: %q: @every takes a second or more", spec)
		}
		s.every = d
		return s, nil
	}
	if expanded, ok := descriptors[strings.ToLower(text)]; ok {
		text = expanded
	} else if strings.HasPrefix(text, "@") {
		return nil, fmt.Errorf("cron: %q: not a shorthand cron knows (@hourly, @daily, @weekly, @monthly, @yearly, @every 5m)", spec)
	}
	fields := strings.Fields(text)
	if len(fields) != 5 {
		return nil, fmt.Errorf("cron: %q: five fields - minute, hour, day of the month, month, day of the week - and not %d", spec, len(fields))
	}
	var err error
	if s.minute, err = field(fields[0], 0, 59, nil); err != nil {
		return nil, fmt.Errorf("cron: %q: the minute: %w", spec, err)
	}
	if s.hour, err = field(fields[1], 0, 23, nil); err != nil {
		return nil, fmt.Errorf("cron: %q: the hour: %w", spec, err)
	}
	if s.dom, err = field(fields[2], 1, 31, nil); err != nil {
		return nil, fmt.Errorf("cron: %q: the day of the month: %w", spec, err)
	}
	if s.month, err = field(fields[3], 1, 12, monthNames); err != nil {
		return nil, fmt.Errorf("cron: %q: the month: %w", spec, err)
	}
	if s.dow, err = field(fields[4], 0, 7, dayNames); err != nil {
		return nil, fmt.Errorf("cron: %q: the day of the week: %w", spec, err)
	}
	// 7 is Sunday too
	if s.dow&(1<<7) != 0 {
		s.dow = s.dow&^(1<<7) | 1
	}
	s.domStar = strings.HasPrefix(fields[2], "*")
	s.dowStar = strings.HasPrefix(fields[4], "*")
	s.allHours = s.hour == 1<<24-1
	// a schedule that never comes is a typo found now, not a job that
	// silently never runs: every day of the month in every month and every
	// weekday comes within 28 years
	if s.Next(time.Date(2000, 1, 1, 0, 0, 0, 0, time.UTC)).IsZero() {
		return nil, fmt.Errorf("cron: %q never comes", spec)
	}
	return s, nil
}

func field(text string, lo, hi int, names map[string]int) (uint64, error) {
	var bits uint64
	for _, item := range strings.Split(text, ",") {
		if item == "" {
			return 0, errors.New("an empty item in a list")
		}
		rng, stepText, stepped := strings.Cut(item, "/")
		step := 1
		if stepped {
			n, err := strconv.Atoi(stepText)
			if err != nil || n < 1 || n > hi {
				return 0, fmt.Errorf("the step %q is not a number from 1 to %d", stepText, hi)
			}
			step = n
		}
		from, to := lo, hi
		switch {
		case rng == "*":
		default:
			a, b, isRange := strings.Cut(rng, "-")
			var err error
			if from, err = value(a, lo, hi, names); err != nil {
				return 0, err
			}
			to = from
			if isRange {
				if to, err = value(b, lo, hi, names); err != nil {
					return 0, err
				}
				if to < from {
					return 0, fmt.Errorf("the range %q runs backwards", rng)
				}
			} else if stepped {
				// 5/15 is 5-max/15
				to = hi
			}
		}
		for v := from; v <= to; v += step {
			bits |= 1 << v
		}
	}
	return bits, nil
}

func value(s string, lo, hi int, names map[string]int) (int, error) {
	if n, ok := names[strings.ToUpper(s)]; ok {
		return n, nil
	}
	n, err := strconv.Atoi(s)
	if err != nil || n < lo || n > hi {
		return 0, fmt.Errorf("%q is not a value from %d to %d", s, lo, hi)
	}
	return n, nil
}

// String is the spec as it was given.
func (s *Spec) String() string { return s.text }

// Location is the time zone the spec's times are read in.
func (s *Spec) Location() *time.Location { return s.loc }

// how far Next looks before it says never: a leap day on a given weekday
// comes within 28 years
const horizon = 29 * 366 * 24 * time.Hour

// Next is the first time of the schedule strictly after after, or the zero
// time when there is none.
//
// On the days the clocks change: a time the clock skips, 02:30 on the night
// it jumps from 02:00 to 03:00, runs at 03:00, the end of the gap; a time
// that happens twice, 02:30 on the night the clock goes back, runs at the
// first. A schedule whose hour field is * runs by the clock that never
// jumps instead: every hour, the repeated one included.
func (s *Spec) Next(after time.Time) time.Time {
	if s.every > 0 {
		since := after.Sub(time.Unix(0, 0))
		if since < 0 {
			return time.Unix(0, 0)
		}
		return time.Unix(0, 0).Add((since/s.every + 1) * s.every).In(after.Location())
	}
	if s.allHours {
		return s.nextAbsolute(after)
	}
	return s.nextWall(after)
}

func (s *Spec) dayMatches(t time.Time) bool {
	dom := s.dom&(1<<t.Day()) != 0
	dow := s.dow&(1<<int(t.Weekday())) != 0
	if s.domStar || s.dowStar {
		return dom && dow
	}
	return dom || dow
}

// nextAbsolute steps through instants, reading each on loc's clock
func (s *Spec) nextAbsolute(after time.Time) time.Time {
	t := after.Truncate(time.Minute).Add(time.Minute)
	limit := after.Add(horizon)
	for t.Before(limit) {
		w := t.In(s.loc)
		switch {
		case s.month&(1<<int(w.Month())) == 0:
			t = forward(t, time.Date(w.Year(), w.Month()+1, 1, 0, 0, 0, 0, s.loc))
		case !s.dayMatches(w):
			t = forward(t, time.Date(w.Year(), w.Month(), w.Day()+1, 0, 0, 0, 0, s.loc))
		case s.minute&(1<<w.Minute()) == 0:
			t = t.Add(time.Minute)
		default:
			return t.In(after.Location())
		}
	}
	return time.Time{}
}

// forward is next, unless a clock change made it no later than t
func forward(t, next time.Time) time.Time {
	if next.After(t) {
		return next
	}
	return t.Add(time.Minute)
}

// nextWall steps through the times on the wall clock - kept as UTC fields,
// which never jump - and turns the first that matches into an instant
func (s *Spec) nextWall(after time.Time) time.Time {
	local := after.In(s.loc)
	w := time.Date(local.Year(), local.Month(), local.Day(), local.Hour(), local.Minute(), 0, 0, time.UTC).Add(time.Minute)
	limit := w.Add(horizon)
	for w.Before(limit) {
		switch {
		case s.month&(1<<int(w.Month())) == 0:
			w = time.Date(w.Year(), w.Month()+1, 1, 0, 0, 0, 0, time.UTC)
		case !s.dayMatches(w):
			w = time.Date(w.Year(), w.Month(), w.Day()+1, 0, 0, 0, 0, time.UTC)
		case s.hour&(1<<w.Hour()) == 0:
			w = w.Truncate(time.Hour).Add(time.Hour)
		case s.minute&(1<<w.Minute()) == 0:
			w = w.Add(time.Minute)
		default:
			t := resolve(w, s.loc)
			// the second pass of an hour the clock repeats: its times came
			// at the first
			if t.After(after) {
				return t.In(after.Location())
			}
			w = w.Add(time.Minute)
		}
	}
	return time.Time{}
}

// resolve is the instant at which loc's clock first reads the wall time w
// (whose fields are kept in UTC), or, for a time the clock skips, the
// instant the gap ends. time.Date picks either side of a change, depending
// on the zone, so the offsets around w are tried one by one.
func resolve(w time.Time, loc *time.Location) time.Time {
	var best time.Time
	seen := map[int]bool{}
	for _, probe := range []time.Duration{-36 * time.Hour, 0, 36 * time.Hour} {
		_, offset := w.Add(probe).In(loc).Zone()
		if seen[offset] {
			continue
		}
		seen[offset] = true
		t := w.Add(-time.Duration(offset) * time.Second)
		if sameWall(t.In(loc), w) && (best.IsZero() || t.Before(best)) {
			best = t
		}
	}
	if !best.IsZero() {
		return best
	}
	// in a gap: the clock reads w under neither offset. The instant it
	// jumped lies between w read at the larger offset and at the smaller;
	// the first instant past w on the clock is it
	lo := w.Add(-14 * time.Hour)
	hi := w.Add(14 * time.Hour)
	for hi.Sub(lo) > time.Second {
		mid := lo.Add(hi.Sub(lo) / 2)
		if wallOf(mid.In(loc)).After(w) {
			hi = mid
		} else {
			lo = mid
		}
	}
	return hi.Truncate(time.Second)
}

func wallOf(t time.Time) time.Time {
	return time.Date(t.Year(), t.Month(), t.Day(), t.Hour(), t.Minute(), t.Second(), t.Nanosecond(), time.UTC)
}

func sameWall(t, w time.Time) bool {
	return t.Year() == w.Year() && t.Month() == w.Month() && t.Day() == w.Day() && t.Hour() == w.Hour() && t.Minute() == w.Minute()
}
