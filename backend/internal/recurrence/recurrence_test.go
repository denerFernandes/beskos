package recurrence

import (
	"testing"
	"time"
)

func utc(y int, m time.Month, d, h int) time.Time { return time.Date(y, m, d, h, 0, 0, 0, time.UTC) }

func TestMonthlyOn31stClampsAndReturns(t *testing.T) {
	first := utc(2026, time.January, 31, 10)
	got := Starts(first, time.Hour, "monthly", time.Time{}, utc(2026, time.January, 1, 0), utc(2026, time.June, 1, 0))
	want := []time.Time{
		utc(2026, time.January, 31, 10), utc(2026, time.February, 28, 10), utc(2026, time.March, 31, 10),
		utc(2026, time.April, 30, 10), utc(2026, time.May, 31, 10),
	}
	if len(got) != len(want) {
		t.Fatalf("got %v, want %v", got, want)
	}
	for i := range want {
		if !got[i].Equal(want[i]) {
			t.Errorf("occurrence %d: got %v, want %v", i, got[i], want[i])
		}
	}
}

func TestYearlyOnLeapDay(t *testing.T) {
	first := utc(2024, time.February, 29, 9)
	if got := Nth(first, "yearly", 1); !got.Equal(utc(2025, time.February, 28, 9)) {
		t.Errorf("2025: got %v", got)
	}
	if got := Nth(first, "yearly", 4); !got.Equal(utc(2028, time.February, 29, 9)) {
		t.Errorf("2028: got %v", got)
	}
}

func TestOldDailySeriesStillExpands(t *testing.T) {
	first := utc(2020, time.January, 1, 8)
	from, to := utc(2026, time.March, 2, 0), utc(2026, time.March, 9, 0)
	got := Starts(first, 30*time.Minute, "daily", time.Time{}, from, to)
	if len(got) != 7 || !got[0].Equal(utc(2026, time.March, 2, 8)) {
		t.Fatalf("got %d occurrences starting %v", len(got), got)
	}
}

func TestUntilAndOverlap(t *testing.T) {
	first := utc(2026, time.March, 2, 23)
	until := utc(2026, time.March, 16, 23)
	// The window starts at midnight: the occurrence that started at 23:00 the day before and is
	// still running (2h long) overlaps it.
	got := Starts(first, 2*time.Hour, "weekly", until, utc(2026, time.March, 10, 0), utc(2026, time.April, 1, 0))
	if len(got) != 2 || !got[0].Equal(utc(2026, time.March, 9, 23)) || !got[1].Equal(utc(2026, time.March, 16, 23)) {
		t.Fatalf("got %v", got)
	}
}

func TestInvalidFrequency(t *testing.T) {
	if got := Starts(utc(2026, 1, 1, 0), time.Hour, "hourly", time.Time{}, utc(2026, 1, 1, 0), utc(2027, 1, 1, 0)); got != nil {
		t.Fatalf("got %v", got)
	}
}
