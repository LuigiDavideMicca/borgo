package cron

import (
	"strings"
	"testing"
	"time"
)

func mustParse(t *testing.T, spec string, loc *time.Location) *Spec {
	t.Helper()
	s, err := Parse(spec, loc)
	if err != nil {
		t.Fatalf("%s: %v", spec, err)
	}
	return s
}

func at(t *testing.T, value string, loc *time.Location) time.Time {
	t.Helper()
	v, err := time.ParseInLocation("2006-01-02 15:04", value, loc)
	if err != nil {
		t.Fatal(err)
	}
	return v
}

func zone(t *testing.T, name string) *time.Location {
	t.Helper()
	loc, err := time.LoadLocation(name)
	if err != nil {
		t.Skipf("no tz data for %s: %v", name, err)
	}
	return loc
}

func TestParseReadsWhatCronReads(t *testing.T) {
	utc := time.UTC
	from := at(t, "2026-12-08 10:17", utc)
	for _, c := range []struct{ spec, want string }{
		{"* * * * *", "2026-12-08 10:18"},
		{"0 3 * * *", "2026-12-09 03:00"},
		{"*/15 * * * *", "2026-12-08 10:30"},
		{"5/20 * * * *", "2026-12-08 10:25"},
		{"0 9-17/4 * * *", "2026-12-08 13:00"},
		{"0,30 * * * *", "2026-12-08 10:30"},
		{"0 0 1 * *", "2027-01-01 00:00"},
		{"0 0 * * MON", "2026-12-14 00:00"},
		{"0 0 * * 7", "2026-12-13 00:00"},
		{"0 0 * * sun", "2026-12-13 00:00"},
		{"0 0 1 jan *", "2027-01-01 00:00"},
		{"0 12 * FEB-MAR *", "2027-02-01 12:00"},
		{"@hourly", "2026-12-08 11:00"},
		{"@daily", "2026-12-09 00:00"},
		{"@midnight", "2026-12-09 00:00"},
		{"@weekly", "2026-12-13 00:00"},
		{"@monthly", "2027-01-01 00:00"},
		{"@yearly", "2027-01-01 00:00"},
		{"@annually", "2027-01-01 00:00"},
		{"0 0 29 2 *", "2028-02-29 00:00"},
		// both day fields restricted: either day will do
		{"0 0 15 * FRI", "2026-12-11 00:00"},
		// one of them * : the other alone decides
		{"0 0 * * FRI", "2026-12-11 00:00"},
		{"0 0 15 * *", "2026-12-15 00:00"},
	} {
		got := mustParse(t, c.spec, utc).Next(from)
		if want := at(t, c.want, utc); !got.Equal(want) {
			t.Errorf("%s: %v, want %v", c.spec, got, want)
		}
	}
}

func TestParseRefusesWhatItCannotRead(t *testing.T) {
	for _, spec := range []string{
		"", "* * * *", "* * * * * *", "60 * * * *", "* 24 * * *", "* * 0 * *", "* * 32 * *", "* * * 13 *", "* * * * 8",
		"*/0 * * * *", "5-1 * * * *", "a * * * *", "1,,2 * * * *", "@sometimes", "@every 0s", "@every 500ms", "@every soon",
		"0 0 30 2 *", "0 0 31 4 *", "CRON_TZ=Nowhere/City 0 0 * * *", "CRON_TZ=Europe/Rome",
	} {
		if _, err := Parse(spec, nil); err == nil {
			t.Errorf("%q was read", spec)
		}
	}
	if _, err := Parse("0 0 30 2 *", nil); err == nil || !strings.Contains(err.Error(), "never comes") {
		t.Errorf("the 30th of February: %v", err)
	}
}

func TestEveryCountsFrom1970SoEveryProcessAgrees(t *testing.T) {
	s := mustParse(t, "@every 5m", nil)
	from := time.Date(2026, 12, 8, 10, 17, 42, 0, time.UTC)
	if got := s.Next(from); !got.Equal(time.Date(2026, 12, 8, 10, 20, 0, 0, time.UTC)) {
		t.Errorf("%v", got)
	}
	if got := s.Next(time.Date(2026, 12, 8, 10, 20, 0, 0, time.UTC)); !got.Equal(time.Date(2026, 12, 8, 10, 25, 0, 0, time.UTC)) {
		t.Errorf("strictly after: %v", got)
	}
	if got := mustParse(t, "@every 90s", nil).Next(time.Unix(0, 0)); !got.Equal(time.Unix(90, 0)) {
		t.Errorf("%v", got)
	}
}

func TestTheTimesAreTheZonesAndUTCWhenNoneIsSaid(t *testing.T) {
	rome := zone(t, "Europe/Rome")
	from := time.Date(2026, 12, 8, 0, 0, 0, 0, time.UTC)
	if got := mustParse(t, "0 3 * * *", nil).Next(from); !got.Equal(time.Date(2026, 12, 8, 3, 0, 0, 0, time.UTC)) {
		t.Errorf("no zone: %v", got)
	}
	if got := mustParse(t, "0 3 * * *", rome).Next(from); !got.Equal(time.Date(2026, 12, 8, 2, 0, 0, 0, time.UTC)) {
		t.Errorf("Rome: %v", got)
	}
	s := mustParse(t, "CRON_TZ=Europe/Rome 0 3 * * *", time.UTC)
	if got := s.Next(from); !got.Equal(time.Date(2026, 12, 8, 2, 0, 0, 0, time.UTC)) || s.Location().String() != "Europe/Rome" {
		t.Errorf("CRON_TZ: %v %v", got, s.Location())
	}
	if got := mustParse(t, "TZ=America/New_York 0 3 * * *", nil).Next(from); !got.Equal(time.Date(2026, 12, 8, 8, 0, 0, 0, time.UTC)) {
		t.Errorf("TZ: %v", got)
	}
}

// the nights the clocks change, in a zone where time.Date picks the later
// side of a repeated hour (Rome) and one where it picks the earlier (New
// York): the answer must not depend on which
func TestAClockChangeSkipsNothingAndRepeatsNothing(t *testing.T) {
	for _, c := range []struct {
		zone, spec, from string
		want             []string
	}{
		// spring: 02:30 does not exist; it runs at 03:00, once
		{"Europe/Rome", "30 2 * * *", "2026-03-28 12:00", []string{"2026-03-29 03:00 CEST", "2026-03-30 02:30 CEST"}},
		{"America/New_York", "30 2 * * *", "2026-03-07 12:00", []string{"2026-03-08 03:00 EDT", "2026-03-09 02:30 EDT"}},
		// autumn: 02:30 (Rome) and 01:30 (New York) happen twice; they run at the first
		{"Europe/Rome", "30 2 * * *", "2026-10-24 12:00", []string{"2026-10-25 02:30 CEST", "2026-10-26 02:30 CET"}},
		{"America/New_York", "30 1 * * *", "2026-10-31 12:00", []string{"2026-11-01 01:30 EDT", "2026-11-02 01:30 EST"}},
		// an hour field of *: the clock that never jumps; the repeated hour runs twice
		{"Europe/Rome", "30 * * * *", "2026-10-25 01:00", []string{"2026-10-25 01:30 CEST", "2026-10-25 02:30 CEST", "2026-10-25 02:30 CET", "2026-10-25 03:30 CET"}},
		// and the skipped one is not there to run
		{"Europe/Rome", "30 * * * *", "2026-03-29 01:00", []string{"2026-03-29 01:30 CET", "2026-03-29 03:30 CEST"}},
	} {
		loc := zone(t, c.zone)
		s := mustParse(t, c.spec, loc)
		cursor := at(t, c.from, loc)
		for _, want := range c.want {
			cursor = s.Next(cursor)
			if got := cursor.In(loc).Format("2006-01-02 15:04 MST"); got != want {
				t.Errorf("%s %s from %s: %s, want %s", c.zone, c.spec, c.from, got, want)
				break
			}
		}
	}
}

func TestNextIsStrictlyLater(t *testing.T) {
	s := mustParse(t, "0 3 * * *", nil)
	three := time.Date(2026, 12, 8, 3, 0, 0, 0, time.UTC)
	if got := s.Next(three); !got.Equal(three.Add(24 * time.Hour)) {
		t.Errorf("%v", got)
	}
	if got := s.Next(three.Add(-time.Nanosecond)); !got.Equal(three) {
		t.Errorf("%v", got)
	}
}
