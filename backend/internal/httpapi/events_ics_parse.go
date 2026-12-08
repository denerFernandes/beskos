package httpapi

import (
	"bufio"
	"bytes"
	"strconv"
	"strings"
	"time"

	"github.com/beskosorg/beskos/backend/internal/recurrence"
)

// iCalendar (RFC 5545) reading: VEVENTs with date/time (UTC, TZID or floating), all-day dates,
// DURATION, a simple RRULE, title, location, description and UID.

type icsEvent struct {
	UID, Title, Location, Description string
	Start, End                        time.Time
	AllDay, hasEnd                    bool
	duration                          time.Duration
	rrule                             string
	Recur                             string    // our scale: '' | daily | weekly | monthly | yearly
	RecurUntil                        time.Time // zero = no end
	Override                          bool      // carries RECURRENCE-ID: one changed occurrence of a series
	ok                                bool
}

// loadZone returns the named IANA zone, or def when the name is empty or unknown.
func loadZone(name string, def *time.Location) *time.Location {
	name = strings.Trim(strings.TrimSpace(name), `"`)
	if name == "" {
		return def
	}
	if loc, err := time.LoadLocation(name); err == nil {
		return loc
	}
	return def
}

// parseICS extracts the VEVENTs from an iCalendar file. Unfolds lines (continuation starts with a
// space/tab) and resolves times: TZID in that zone, floating times and all-day dates in `loc`
// (the importing user's zone). All-day events span local midnight to 23:59:59 of the last day,
// the same convention the calendar uses when it creates them.
func parseICS(data []byte, loc *time.Location) []icsEvent {
	var out []icsEvent
	var cur *icsEvent
	sc := bufio.NewScanner(bytes.NewReader(data))
	sc.Buffer(make([]byte, 0, 64*1024), 1024*1024)
	var logical string
	handle := func(line string) {
		if line == "" {
			return
		}
		up := strings.ToUpper(line)
		switch {
		case up == "BEGIN:VEVENT":
			cur = &icsEvent{ok: true}
		case up == "END:VEVENT":
			if cur != nil {
				finishICSEvent(cur, loc)
				out = append(out, *cur)
				cur = nil
			}
		case cur != nil:
			applyICSLine(cur, line, loc)
		}
	}
	for sc.Scan() {
		raw := strings.TrimRight(sc.Text(), "\r")
		if len(raw) > 0 && (raw[0] == ' ' || raw[0] == '\t') {
			logical += raw[1:]
			continue
		}
		handle(logical)
		logical = raw
	}
	handle(logical)
	return out
}

func applyICSLine(e *icsEvent, line string, loc *time.Location) {
	colon := strings.IndexByte(line, ':')
	if colon < 0 {
		return
	}
	nameParams, rawValue := line[:colon], line[colon+1:]
	parts := strings.Split(nameParams, ";")
	prop := strings.ToUpper(parts[0])
	isDate, zone := false, loc
	for _, p := range parts[1:] {
		k, v, _ := strings.Cut(p, "=")
		switch strings.ToUpper(k) {
		case "VALUE":
			isDate = strings.EqualFold(v, "DATE")
		case "TZID":
			zone = loadZone(v, loc)
		}
	}
	value := icsUnesc(rawValue)
	switch prop {
	case "UID":
		e.UID = strings.TrimSpace(rawValue)
	case "SUMMARY":
		e.Title = value
	case "LOCATION":
		e.Location = value
	case "DESCRIPTION":
		e.Description = value
	case "DTSTART":
		if t, allDay, ok := parseICSTime(rawValue, isDate, zone); ok {
			e.Start, e.AllDay = t, allDay
		} else {
			e.ok = false
		}
	case "DTEND":
		if t, _, ok := parseICSTime(rawValue, isDate, zone); ok {
			e.End, e.hasEnd = t, true
		}
	case "DURATION":
		e.duration = parseICSDuration(rawValue)
	case "RRULE":
		e.rrule = rawValue
	case "RECURRENCE-ID":
		e.Override = true
	}
}

// finishICSEvent settles the end and the recurrence once the whole VEVENT was read.
func finishICSEvent(e *icsEvent, loc *time.Location) {
	if !e.ok || e.Start.IsZero() {
		e.ok = false
		return
	}
	if e.AllDay {
		// DTEND of a date is EXCLUSIVE: the last day is the one before it.
		last := e.Start
		if e.hasEnd && e.End.After(e.Start) {
			last = e.End.AddDate(0, 0, -1)
		} else if e.duration >= 24*time.Hour {
			last = e.Start.AddDate(0, 0, int(e.duration/(24*time.Hour))-1)
		}
		y, m, d := last.Date()
		e.End = time.Date(y, m, d, 23, 59, 59, 0, last.Location())
	} else if !e.hasEnd {
		e.End = e.Start.Add(e.duration)
	}
	if !e.End.After(e.Start) {
		e.End = e.Start.Add(time.Hour)
	}
	if e.rrule != "" {
		e.Recur, e.RecurUntil = parseRRule(e.rrule, e.Start, loc)
	}
}

// parseICSTime reads 20300310T140000Z (UTC), 20300310T140000 (in `zone`: the TZID, or the user's
// zone for a floating time) and 20300310 (DATE, all-day, local midnight in `zone`).
func parseICSTime(v string, isDate bool, zone *time.Location) (time.Time, bool, bool) {
	v = strings.TrimSpace(v)
	if isDate || (len(v) == 8 && !strings.Contains(v, "T")) {
		if t, err := time.ParseInLocation("20060102", v, zone); err == nil {
			return t, true, true
		}
		return time.Time{}, false, false
	}
	if t, err := time.Parse("20060102T150405Z", v); err == nil {
		return t.UTC(), false, true
	}
	if t, err := time.ParseInLocation("20060102T150405", v, zone); err == nil {
		return t, false, true
	}
	return time.Time{}, false, false
}

// parseICSDuration reads the common DURATION forms (P1D, PT1H30M, P1W, P1DT2H); 0 when unreadable.
func parseICSDuration(v string) time.Duration {
	v = strings.TrimPrefix(strings.ToUpper(strings.TrimSpace(v)), "+")
	if !strings.HasPrefix(v, "P") {
		return 0
	}
	var total time.Duration
	num := ""
	for _, c := range v[1:] {
		switch {
		case c >= '0' && c <= '9':
			num += string(c)
		case c == 'T':
		default:
			n, err := strconv.Atoi(num)
			if err != nil {
				return 0
			}
			num = ""
			unit := map[rune]time.Duration{'W': 7 * 24 * time.Hour, 'D': 24 * time.Hour, 'H': time.Hour, 'M': time.Minute, 'S': time.Second}[c]
			if unit == 0 {
				return 0
			}
			total += time.Duration(n) * unit
		}
	}
	return total
}

// parseRRule maps an RRULE onto the calendar's fixed scale. Only rules the scale can express are
// kept (INTERVAL 1, and BY* parts that repeat the start's own day, weekday or month); anything
// else returns "" and the event is imported as its first occurrence only. COUNT becomes an end
// date.
func parseRRule(rule string, start time.Time, loc *time.Location) (string, time.Time) {
	parts := map[string]string{}
	for _, p := range strings.Split(rule, ";") {
		k, v, _ := strings.Cut(p, "=")
		parts[strings.ToUpper(strings.TrimSpace(k))] = strings.ToUpper(strings.TrimSpace(v))
	}
	freq := strings.ToLower(parts["FREQ"])
	if !recurrence.Valid(freq) || (parts["INTERVAL"] != "" && parts["INTERVAL"] != "1") {
		return "", time.Time{}
	}
	for k, v := range parts {
		if !rrulePartImplied(k, v, freq, start) {
			return "", time.Time{}
		}
	}
	var until time.Time
	if u := parts["UNTIL"]; u != "" {
		t, allDay, ok := parseICSTime(u, false, loc)
		if !ok {
			return "", time.Time{}
		}
		if allDay {
			t = t.Add(24*time.Hour - time.Second)
		}
		until = t
	} else if c := parts["COUNT"]; c != "" {
		n, err := strconv.Atoi(c)
		if err != nil || n < 1 {
			return "", time.Time{}
		}
		until = recurrence.Nth(start, freq, n-1)
	}
	return freq, until
}

// rrulePartImplied reports whether an RRULE part adds nothing beyond what the scale already does.
func rrulePartImplied(key, value, freq string, start time.Time) bool {
	switch key {
	case "FREQ", "INTERVAL", "UNTIL", "COUNT", "WKST", "":
		return true
	case "BYDAY":
		days := []string{"SU", "MO", "TU", "WE", "TH", "FR", "SA"}
		return freq == "weekly" && value == days[start.Weekday()]
	case "BYMONTHDAY":
		return (freq == "monthly" || freq == "yearly") && value == strconv.Itoa(start.Day())
	case "BYMONTH":
		return freq == "yearly" && value == strconv.Itoa(int(start.Month()))
	}
	return false
}

func icsUnesc(s string) string {
	s = strings.ReplaceAll(s, "\\n", "\n")
	s = strings.ReplaceAll(s, "\\N", "\n")
	s = strings.ReplaceAll(s, "\\,", ",")
	s = strings.ReplaceAll(s, "\\;", ";")
	s = strings.ReplaceAll(s, "\\\\", "\\")
	return s
}
