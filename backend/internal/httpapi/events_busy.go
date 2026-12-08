package httpapi

import (
	"context"
	"sort"
	"time"

	"github.com/google/uuid"

	"github.com/beskosorg/beskos/backend/internal/db"
	"github.com/beskosorg/beskos/backend/internal/recurrence"
)

// expandRecurrence generates the occurrences of a recurring master that overlap [from, to). Each
// occurrence is a copy with starts_at/ends_at shifted (same id as the master — editing or deleting
// affects the whole series).
func expandRecurrence(m db.Event, from, to time.Time) []db.Event {
	var until time.Time
	if m.RecurUntil.Valid {
		until = m.RecurUntil.Time
	}
	dur := m.EndsAt.Sub(m.StartsAt)
	starts := recurrence.Starts(m.StartsAt, dur, m.Recur, until, from, to)
	out := make([]db.Event, 0, len(starts))
	for _, s := range starts {
		e := m
		e.StartsAt = s
		e.EndsAt = s.Add(dur)
		out = append(out, e)
	}
	return out
}

// occurrencesIn returns the event itself when it is a one-off overlapping [from, to), or its
// occurrences in that range when it is a recurring master.
func occurrencesIn(e db.Event, from, to time.Time) []db.Event {
	if e.Recur != "" {
		return expandRecurrence(e, from, to)
	}
	if e.StartsAt.Before(to) && e.EndsAt.After(from) {
		return []db.Event{e}
	}
	return nil
}

// busyEvents returns the occurrences that occupy the user's time in [from, to): their own live
// events and the ones they accepted, with recurring series expanded. `except` (when not Nil)
// leaves out one event, the one being edited. All-day events count only when includeAllDay.
func (s *Server) busyEvents(ctx context.Context, tenantID, userID uuid.UUID, from, to time.Time, except uuid.UUID, includeAllDay bool) ([]db.Event, error) {
	rows, err := s.q.ListBusyEvents(ctx, db.ListBusyEventsParams{
		TenantID: tenantID, IncludeAllDay: includeAllDay, UserID: userID, FromTs: from, ToTs: to,
	})
	if err != nil {
		return nil, err
	}
	out := []db.Event{}
	for _, e := range rows {
		if e.ID == except {
			continue
		}
		out = append(out, occurrencesIn(e, from, to)...)
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].StartsAt.Before(out[j].StartsAt) })
	return out, nil
}
