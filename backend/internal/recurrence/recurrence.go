// Package recurrence expands the fixed recurrence scale of calendar events (daily, weekly,
// monthly, yearly) into occurrence start times.
//
// Occurrence n is always computed from the first start, never from the previous occurrence: a
// monthly series on the 31st lands on the last day of shorter months and returns to the 31st
// afterwards, and a yearly series on 29 February lands on 28 February in common years.
// Arithmetic is done in UTC.
package recurrence

import "time"

// maxPerWindow caps the occurrences returned for one window, as a guard against a malformed
// series producing an unbounded list.
const maxPerWindow = 1000

// Valid reports whether freq is one of the supported frequencies.
func Valid(freq string) bool {
	switch freq {
	case "daily", "weekly", "monthly", "yearly":
		return true
	}
	return false
}

// Nth returns the start of occurrence n (n = 0 is the first start itself).
func Nth(first time.Time, freq string, n int) time.Time {
	first = first.UTC()
	switch freq {
	case "daily":
		return first.AddDate(0, 0, n)
	case "weekly":
		return first.AddDate(0, 0, 7*n)
	case "monthly":
		return addMonths(first, n)
	case "yearly":
		return addMonths(first, 12*n)
	}
	return first
}

// addMonths moves t forward by n months, clamping the day to the last day of the target month.
func addMonths(t time.Time, n int) time.Time {
	y, m, d := t.Date()
	last := time.Date(y, m+time.Month(n)+1, 0, 0, 0, 0, 0, time.UTC).Day()
	if d > last {
		d = last
	}
	return time.Date(y, m+time.Month(n), d, t.Hour(), t.Minute(), t.Second(), t.Nanosecond(), time.UTC)
}

// firstIndex returns an occurrence index at or before the first occurrence that can end after
// `from`, so expansion starts near the window instead of at the first start.
func firstIndex(first time.Time, dur time.Duration, freq string, from time.Time) int {
	ref := from.Add(-dur)
	if !ref.After(first) {
		return 0
	}
	n := 0
	switch freq {
	case "daily":
		n = int(ref.Sub(first) / (24 * time.Hour))
	case "weekly":
		n = int(ref.Sub(first) / (7 * 24 * time.Hour))
	case "monthly":
		n = monthsBetween(first, ref) - 1
	case "yearly":
		n = monthsBetween(first, ref)/12 - 1
	}
	if n < 0 {
		return 0
	}
	return n
}

func monthsBetween(a, b time.Time) int {
	ay, am, _ := a.UTC().Date()
	by, bm, _ := b.UTC().Date()
	return (by-ay)*12 + int(bm-am)
}

// Starts returns the start times of the occurrences that overlap [from, to): an occurrence of
// length dur is included when it starts before `to` and ends after `from`. A non-zero `until`
// excludes occurrences that start after it.
func Starts(first time.Time, dur time.Duration, freq string, until, from, to time.Time) []time.Time {
	if !Valid(freq) {
		return nil
	}
	first = first.UTC()
	var out []time.Time
	start := firstIndex(first, dur, freq, from)
	for n := start; len(out) < maxPerWindow && n-start < 2*maxPerWindow; n++ {
		occ := Nth(first, freq, n)
		if !occ.Before(to) || (!until.IsZero() && occ.After(until)) {
			break
		}
		if occ.Add(dur).After(from) {
			out = append(out, occ)
		}
	}
	return out
}
