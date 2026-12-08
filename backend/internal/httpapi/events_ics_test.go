package httpapi

import (
	"bytes"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/beskosorg/beskos/backend/internal/db"
)

func saoPaulo(t *testing.T) *time.Location {
	t.Helper()
	loc, err := time.LoadLocation("America/Sao_Paulo")
	if err != nil {
		t.Skip("no tzdata")
	}
	return loc
}

const sampleICS = "BEGIN:VCALENDAR\r\n" +
	"BEGIN:VEVENT\r\nUID:a@x\r\nSUMMARY:Review\r\nDTSTART;TZID=America/Sao_Paulo:20260310T140000\r\n" +
	"DTEND;TZID=America/Sao_Paulo:20260310T150000\r\nEND:VEVENT\r\n" +
	"BEGIN:VEVENT\r\nUID:b@x\r\nSUMMARY:Holiday\r\nDTSTART;VALUE=DATE:20260310\r\nDTEND;VALUE=DATE:20260311\r\nEND:VEVENT\r\n" +
	"BEGIN:VEVENT\r\nUID:c@x\r\nSUMMARY:Standup\r\nDTSTART:20260302T120000Z\r\nDURATION:PT15M\r\n" +
	"RRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=3\r\nEND:VEVENT\r\n" +
	"BEGIN:VEVENT\r\nUID:d@x\r\nSUMMARY:Every other week\r\nDTSTART:20260302T120000Z\r\nDTEND:20260302T130000Z\r\n" +
	"RRULE:FREQ=WEEKLY;INTERVAL=2\r\nEND:VEVENT\r\n" +
	"END:VCALENDAR\r\n"

func TestParseICSZonesAllDayAndRecurrence(t *testing.T) {
	loc := saoPaulo(t)
	evs := parseICS([]byte(sampleICS), loc)
	if len(evs) != 4 {
		t.Fatalf("got %d events", len(evs))
	}
	// 14:00 in Sao Paulo (UTC-3) is 17:00 UTC.
	if got := evs[0].Start.UTC(); !got.Equal(time.Date(2026, 3, 10, 17, 0, 0, 0, time.UTC)) {
		t.Errorf("TZID start = %v", got)
	}
	// An all-day date is local midnight to 23:59:59 of the same day, in the user's zone.
	h := evs[1]
	if !h.AllDay || !h.Start.Equal(time.Date(2026, 3, 10, 0, 0, 0, 0, loc)) || !h.End.Equal(time.Date(2026, 3, 10, 23, 59, 59, 0, loc)) {
		t.Errorf("all-day = %v → %v (all_day %v)", h.Start, h.End, h.AllDay)
	}
	s := evs[2]
	if s.Recur != "weekly" || !s.End.Equal(s.Start.Add(15*time.Minute)) {
		t.Errorf("weekly = %q, end %v", s.Recur, s.End)
	}
	if !s.RecurUntil.Equal(time.Date(2026, 3, 16, 12, 0, 0, 0, time.UTC)) {
		t.Errorf("COUNT=3 until = %v", s.RecurUntil)
	}
	if evs[3].Recur != "" {
		t.Errorf("INTERVAL=2 cannot be expressed and must import as one event, got %q", evs[3].Recur)
	}
}

func TestExportAllDayIsOneDayInUserZone(t *testing.T) {
	loc := saoPaulo(t)
	e := db.Event{
		ID: uuid.New(), Title: "Holiday", AllDay: true,
		StartsAt: time.Date(2026, 3, 10, 0, 0, 0, 0, loc), EndsAt: time.Date(2026, 3, 10, 23, 59, 59, 0, loc),
	}
	var b bytes.Buffer
	writeVEvent(&b, e, "20260101T000000Z", loc)
	out := b.String()
	if !strings.Contains(out, "DTSTART;VALUE=DATE:20260310") || !strings.Contains(out, "DTEND;VALUE=DATE:20260311") {
		t.Fatalf("export:\n%s", out)
	}
}

func TestExportRecurrence(t *testing.T) {
	e := db.Event{
		ID: uuid.New(), Title: "Close", Recur: "monthly",
		StartsAt: time.Date(2026, 1, 31, 15, 0, 0, 0, time.UTC), EndsAt: time.Date(2026, 1, 31, 16, 0, 0, 0, time.UTC),
		RecurUntil: pgtype.Timestamptz{Time: time.Date(2026, 12, 31, 23, 0, 0, 0, time.UTC), Valid: true},
	}
	got := rruleFor(e, time.UTC)
	want := "FREQ=MONTHLY;BYMONTHDAY=28,29,30,31;BYSETPOS=-1;UNTIL=20261231T230000Z"
	if got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
}

func TestEventTimesRejectsEndBeforeStart(t *testing.T) {
	if _, _, code := eventTimes("2026-03-10T14:00:00Z", "2026-03-10T13:00:00Z"); code != "events.end_before_start" {
		t.Errorf("code = %q", code)
	}
	if _, _, code := eventTimes("2026-03-10T14:00:00Z", "2026-03-10T14:00:00Z"); code != "events.end_before_start" {
		t.Errorf("zero length: code = %q", code)
	}
	if _, _, code := eventTimes("", "2026-03-10T14:00:00Z"); code != "events.invalid" {
		t.Errorf("empty: code = %q", code)
	}
	if _, _, code := eventTimes("2026-03-10T14:00:00Z", "2026-03-10T15:00:00Z"); code != "" {
		t.Errorf("valid: code = %q", code)
	}
}

func TestOccurrencesIn(t *testing.T) {
	from, to := time.Date(2026, 3, 9, 0, 0, 0, 0, time.UTC), time.Date(2026, 3, 16, 0, 0, 0, 0, time.UTC)
	daily := db.Event{Recur: "daily", StartsAt: time.Date(2024, 1, 1, 9, 0, 0, 0, time.UTC), EndsAt: time.Date(2024, 1, 1, 10, 0, 0, 0, time.UTC)}
	if got := occurrencesIn(daily, from, to); len(got) != 7 {
		t.Errorf("daily series older than the window: %d occurrences", len(got))
	}
	oneOff := db.Event{StartsAt: time.Date(2026, 3, 20, 9, 0, 0, 0, time.UTC), EndsAt: time.Date(2026, 3, 20, 10, 0, 0, 0, time.UTC)}
	if got := occurrencesIn(oneOff, from, to); len(got) != 0 {
		t.Errorf("one-off outside the window: %d", len(got))
	}
}

func TestTimesChanged(t *testing.T) {
	a := db.Event{StartsAt: time.Date(2026, 3, 10, 9, 0, 0, 0, time.UTC), EndsAt: time.Date(2026, 3, 10, 10, 0, 0, 0, time.UTC)}
	b := a
	b.Title = "renamed"
	if timesChanged(a, b) {
		t.Error("a rename is not a time change")
	}
	b.EndsAt = b.EndsAt.Add(15 * time.Minute)
	if !timesChanged(a, b) {
		t.Error("a longer event is a time change")
	}
}
