package httpapi

import (
	"bytes"
	"fmt"
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/beskosorg/beskos/backend/internal/db"
)

// Import/export of events in iCalendar (RFC 5545) — the universal calendar format (Google, Apple,
// Outlook). Covers VEVENT with date/time, all-day, a simple recurrence, title, location, and
// description. All-day dates are read and written in the zone the browser sends (`tz`), the zone
// in which the calendar stores them as local midnight to 23:59:59.

const icsWide = 100 * 365 * 24 * time.Hour // "everything" window to export the entire calendar

func (s *Server) handleExportEvents(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	loc := loadZone(r.URL.Query().Get("tz"), time.UTC)
	now := time.Now()
	events, err := s.q.ListEventsRange(r.Context(), db.ListEventsRangeParams{
		OwnerUserID: pgtype.UUID{Bytes: mu.ID, Valid: true}, EndsAt: now.Add(-icsWide), StartsAt: now.Add(icsWide),
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "events.failed")
		return
	}
	// Events the user was invited to and did not decline are on their calendar too.
	invited, err := s.q.ListInvitedEvents(r.Context(), mu.ID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "events.failed")
		return
	}
	for _, iv := range invited {
		if iv.MyRsvp != "declined" && iv.TenantID == mu.TenantID {
			events = append(events, invitedToEvent(iv))
		}
	}
	var b bytes.Buffer
	b.WriteString("BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Beskos//Calendar//EN\r\nCALSCALE:GREGORIAN\r\n")
	stamp := now.UTC().Format("20060102T150405Z")
	for _, e := range events {
		writeVEvent(&b, e, stamp, loc)
	}
	b.WriteString("END:VCALENDAR\r\n")
	w.Header().Set("Content-Type", "text/calendar; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="calendar.ics"`)
	_, _ = w.Write(b.Bytes())
}

func icsEsc(s string) string {
	s = strings.ReplaceAll(s, "\\", "\\\\")
	s = strings.ReplaceAll(s, "\n", "\\n")
	s = strings.ReplaceAll(s, ";", "\\;")
	s = strings.ReplaceAll(s, ",", "\\,")
	return s
}

func writeVEvent(b *bytes.Buffer, e db.Event, stamp string, loc *time.Location) {
	b.WriteString("BEGIN:VEVENT\r\n")
	fmt.Fprintf(b, "UID:%s@mailin\r\n", e.ID)
	fmt.Fprintf(b, "DTSTAMP:%s\r\n", stamp)
	if e.AllDay {
		// All-day: DATE with no time, taken in the user's zone. DTEND is EXCLUSIVE → last day + 1.
		fmt.Fprintf(b, "DTSTART;VALUE=DATE:%s\r\n", e.StartsAt.In(loc).Format("20060102"))
		fmt.Fprintf(b, "DTEND;VALUE=DATE:%s\r\n", e.EndsAt.In(loc).AddDate(0, 0, 1).Format("20060102"))
	} else {
		fmt.Fprintf(b, "DTSTART:%s\r\n", e.StartsAt.UTC().Format("20060102T150405Z"))
		fmt.Fprintf(b, "DTEND:%s\r\n", e.EndsAt.UTC().Format("20060102T150405Z"))
	}
	if rule := rruleFor(e, loc); rule != "" {
		fmt.Fprintf(b, "RRULE:%s\r\n", rule)
	}
	fmt.Fprintf(b, "SUMMARY:%s\r\n", icsEsc(e.Title))
	if e.Location != "" {
		fmt.Fprintf(b, "LOCATION:%s\r\n", icsEsc(e.Location))
	}
	if e.Description != "" {
		fmt.Fprintf(b, "DESCRIPTION:%s\r\n", icsEsc(e.Description))
	}
	b.WriteString("END:VEVENT\r\n")
}

// rruleFor writes the event's recurrence as an RRULE. A monthly series on the 29th–31st (and a
// yearly one on 29 February) falls on the last day of shorter months here, which RRULE expresses
// as "the last of these month days".
func rruleFor(e db.Event, loc *time.Location) string {
	if e.Recur == "" {
		return ""
	}
	rule := "FREQ=" + strings.ToUpper(e.Recur)
	start := e.StartsAt.UTC()
	if e.AllDay {
		start = e.StartsAt.In(loc)
	}
	switch day := start.Day(); {
	case e.Recur == "monthly" && day > 28:
		rule += ";BYMONTHDAY=" + monthDaysFrom28(day) + ";BYSETPOS=-1"
	case e.Recur == "yearly" && start.Month() == time.February && day == 29:
		rule += ";BYMONTH=2;BYMONTHDAY=28,29;BYSETPOS=-1"
	}
	if e.RecurUntil.Valid {
		if e.AllDay {
			rule += ";UNTIL=" + e.RecurUntil.Time.In(loc).Format("20060102")
		} else {
			rule += ";UNTIL=" + e.RecurUntil.Time.UTC().Format("20060102T150405Z")
		}
	}
	return rule
}

// monthDaysFrom28 lists the month days 28..day ("28,29,30").
func monthDaysFrom28(day int) string {
	days := make([]string, 0, 4)
	for d := 28; d <= day; d++ {
		days = append(days, fmt.Sprint(d))
	}
	return strings.Join(days, ",")
}

func (s *Server) handleImportEvents(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	file, _, err := r.FormFile("file")
	if err != nil {
		writeErr(w, http.StatusBadRequest, "events.import_no_file")
		return
	}
	defer file.Close()
	var buf bytes.Buffer
	if _, err := buf.ReadFrom(file); err != nil {
		writeErr(w, http.StatusBadRequest, "events.import_failed")
		return
	}
	loc := loadZone(r.FormValue("tz"), time.UTC)
	events := parseICS(buf.Bytes(), loc)
	// A changed occurrence of a series that is imported as a series would show up twice.
	series := map[string]bool{}
	for _, ev := range events {
		if ev.ok && ev.Recur != "" && !ev.Override && ev.UID != "" {
			series[ev.UID] = true
		}
	}
	imported := 0
	for _, ev := range events {
		if !ev.ok || ev.Title == "" || (ev.Override && series[ev.UID]) {
			continue
		}
		if dup, err := s.q.ImportedEventExists(r.Context(), db.ImportedEventExistsParams{
			OwnerUserID: mu.ID, TenantID: mu.TenantID, Title: ev.Title, StartsAt: ev.Start, EndsAt: ev.End,
		}); err != nil || dup {
			continue // already in the calendar (the same file imported again)
		}
		var until pgtype.Timestamptz
		if ev.Recur != "" && !ev.RecurUntil.IsZero() {
			until = pgtype.Timestamptz{Time: ev.RecurUntil, Valid: true}
		}
		remind := int32(10)
		if ev.AllDay {
			remind = 0
		}
		if _, err := s.q.CreateEvent(r.Context(), db.CreateEventParams{
			TenantID: mu.TenantID, OwnerUserID: pgtype.UUID{Bytes: mu.ID, Valid: true},
			Title: ev.Title, Description: ev.Description, Location: ev.Location, Color: "#116466",
			StartsAt: ev.Start, EndsAt: ev.End, Tags: []string{}, RemindMinutes: remind, AllDay: ev.AllDay,
			Recur: ev.Recur, RecurUntil: until,
		}); err != nil {
			log.Printf("events: importing %q for %s: %v", ev.Title, mu.ID, err)
			continue
		}
		imported++
	}
	writeJSON(w, http.StatusOK, map[string]int{"imported": imported})
}
