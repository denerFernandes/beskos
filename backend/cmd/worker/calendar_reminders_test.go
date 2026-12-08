package main

import (
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/beskosorg/beskos/backend/internal/db"
)

func TestDueOccurrenceOneOff(t *testing.T) {
	now := time.Date(2026, 3, 10, 9, 52, 0, 0, time.UTC)
	e := db.ListEventReminderCandidatesRow{StartsAt: time.Date(2026, 3, 10, 10, 0, 0, 0, time.UTC), RemindMinutes: 10}
	if _, ok := dueOccurrence(e, now); !ok {
		t.Fatal("a one-off event 8 minutes away with a 10-minute reminder is due")
	}
	e.RemindMinutes = 5
	if _, ok := dueOccurrence(e, now); ok {
		t.Fatal("a 5-minute reminder is not due 8 minutes before")
	}
}

func TestDueOccurrenceSeriesRemindsEveryOccurrence(t *testing.T) {
	first := time.Date(2026, 1, 5, 10, 0, 0, 0, time.UTC) // a Monday
	e := db.ListEventReminderCandidatesRow{StartsAt: first, RemindMinutes: 15, Recur: "weekly"}
	now := time.Date(2026, 3, 16, 9, 50, 0, 0, time.UTC) // ten weeks later, 10 min before
	occ, ok := dueOccurrence(e, now)
	if !ok || !occ.Equal(time.Date(2026, 3, 16, 10, 0, 0, 0, time.UTC)) {
		t.Fatalf("got %v %v", occ, ok)
	}
	// After the series ended nothing is due.
	e.RecurUntil = pgtype.Timestamptz{Time: time.Date(2026, 3, 1, 0, 0, 0, 0, time.UTC), Valid: true}
	if _, ok := dueOccurrence(e, now); ok {
		t.Fatal("an ended series must not remind")
	}
}

func TestDueOccurrenceSkipsMomentsLongPast(t *testing.T) {
	now := time.Date(2026, 3, 10, 9, 0, 0, 0, time.UTC)
	created := now.Add(-48 * time.Hour)
	// A one-day reminder for an event three hours away: its moment passed 21 hours ago.
	e := db.ListEventReminderCandidatesRow{StartsAt: now.Add(3 * time.Hour), RemindMinutes: 1440, CreatedAt: created}
	if _, ok := dueOccurrence(e, now); ok {
		t.Fatal("a reminder moment far outside the window must not fire")
	}
	// The same for a series: no catch-up for the occurrence whose moment is long gone.
	e = db.ListEventReminderCandidatesRow{StartsAt: now.Add(-30*24*time.Hour + 3*time.Hour), RemindMinutes: 1440, Recur: "daily", CreatedAt: created}
	if _, ok := dueOccurrence(e, now); ok {
		t.Fatal("a series occurrence whose moment is far outside the window must not fire")
	}
}

func TestDueOccurrenceCreatedAfterMoment(t *testing.T) {
	now := time.Date(2026, 3, 10, 9, 0, 0, 0, time.UTC)
	// Created two minutes ago, starting in an hour, with a one-day reminder: reminded once now.
	e := db.ListEventReminderCandidatesRow{StartsAt: now.Add(time.Hour), RemindMinutes: 1440, CreatedAt: now.Add(-2 * time.Minute)}
	if _, ok := dueOccurrence(e, now); !ok {
		t.Fatal("an event created after its reminder moment is reminded right away")
	}
}
