package httpapi

import (
	"context"
	"log"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/beskosorg/beskos/backend/internal/db"
	"github.com/beskosorg/beskos/backend/internal/notify"
)

// Event changes that reach other people and other modules: time validation, the conflict
// warning, the linked meeting, and the notices to guests when an event moves or is deleted.

// eventTimes parses an event's start and end (RFC 3339). Returns an error code when either is
// invalid or when the end is not after the start.
func eventTimes(startRaw, endRaw string) (time.Time, time.Time, string) {
	starts, err1 := time.Parse(time.RFC3339, startRaw)
	ends, err2 := time.Parse(time.RFC3339, endRaw)
	if err1 != nil || err2 != nil {
		return time.Time{}, time.Time{}, "events.invalid"
	}
	if !ends.After(starts) {
		return time.Time{}, time.Time{}, "events.end_before_start"
	}
	return starts, ends, ""
}

// writeConflicts answers 409 with the events that clash with [starts, ends) and reports whether it
// did. All-day events neither raise nor take part in conflicts. `except` is the event being edited.
func (s *Server) writeConflicts(w http.ResponseWriter, ctx context.Context, mu db.MailUser, starts, ends time.Time, except uuid.UUID, allDay bool) bool {
	if allDay {
		return false
	}
	conflicts, err := s.busyEvents(ctx, mu.TenantID, mu.ID, starts, ends, except, false)
	if err != nil {
		log.Printf("events: conflict check for %s: %v", mu.ID, err)
		return false
	}
	if len(conflicts) == 0 {
		return false
	}
	writeJSON(w, http.StatusConflict, map[string]any{"error_code": "events.conflict", "conflicts": conflicts})
	return true
}

// timesChanged reports whether an update moved the event (or changed its recurrence).
func timesChanged(before, after db.Event) bool {
	return !before.StartsAt.Equal(after.StartsAt) || !before.EndsAt.Equal(after.EndsAt) ||
		before.Recur != after.Recur || before.RecurUntil != after.RecurUntil
}

// syncEventMeeting carries the event's title and times over to its linked scheduled meeting.
func (s *Server) syncEventMeeting(ctx context.Context, ev db.Event) {
	if ev.MeetingRoom == "" {
		return
	}
	err := s.q.SyncEventMeetingTimes(ctx, db.SyncEventMeetingTimesParams{
		StartsAt: pgtype.Timestamptz{Time: ev.StartsAt, Valid: true}, EndsAt: pgtype.Timestamptz{Time: ev.EndsAt, Valid: true}, Title: ev.Title,
		EventID: pgUUID(ev.ID), TenantID: ev.TenantID,
	})
	if err != nil {
		log.Printf("events: syncing the meeting of %s: %v", ev.ID, err)
	}
}

// externalWhen formats an event time for an e-mail to an outside guest.
func externalWhen(t time.Time) string { return t.UTC().Format("02/01/2006 15:04") + " UTC" }

// actorName is how a guest sees who changed the event.
func actorName(mu db.MailUser) string {
	if mu.Name != "" {
		return mu.Name
	}
	return mu.Email
}

// notifyEventRescheduled tells the guests that the event moved: invitees in the app, outside
// guests by e-mail. Guests added by the same update already got the invitation and are skipped.
func (s *Server) notifyEventRescheduled(ctx context.Context, ev db.Event, actor db.MailUser, newInvitees map[uuid.UUID]bool, newExternals map[string]bool) {
	when := ev.StartsAt.UTC().Format(time.RFC3339)
	args := map[string]string{"actor": actor.Name, "title": ev.Title, "when": when}
	if invites, err := s.q.ListEventInvites(ctx, ev.ID); err == nil {
		for _, i := range invites {
			if newInvitees[i.UserID] || i.Status == "declined" {
				continue
			}
			s.notifyUser(ctx, ev.TenantID, i.UserID, "event_updated", "Event moved: "+ev.Title,
				actor.Name+" changed the time — "+when, eventLink(ev.ID, ev.StartsAt), uuid.Nil, args)
		}
	} else {
		log.Printf("events: listing invitees of %s: %v", ev.ID, err)
	}
	if emails, err := s.q.ListEventExternals(ctx, ev.ID); err == nil {
		for _, email := range emails {
			if newExternals[email] {
				continue
			}
			s.sendMsg(email, notify.EventRescheduled(actor.Language, actorName(actor), ev.Title,
				externalWhen(ev.StartsAt), ev.Location, s.meetURL(ev)))
		}
	} else {
		log.Printf("events: listing external guests of %s: %v", ev.ID, err)
	}
}

// notifyEventCancelled tells the guests that the event was deleted.
func (s *Server) notifyEventCancelled(ctx context.Context, ev db.Event, actor db.MailUser) {
	when := ev.StartsAt.UTC().Format(time.RFC3339)
	args := map[string]string{"actor": actor.Name, "title": ev.Title, "when": when}
	if invites, err := s.q.ListEventInvites(ctx, ev.ID); err == nil {
		for _, i := range invites {
			if i.Status == "declined" {
				continue
			}
			s.notifyUser(ctx, ev.TenantID, i.UserID, "event_cancelled", "Event canceled: "+ev.Title,
				actor.Name+" canceled the event — "+when, "", uuid.Nil, args)
		}
	} else {
		log.Printf("events: listing invitees of %s: %v", ev.ID, err)
	}
	if emails, err := s.q.ListEventExternals(ctx, ev.ID); err == nil {
		for _, email := range emails {
			s.sendMsg(email, notify.EventCancelled(actor.Language, actorName(actor), ev.Title, externalWhen(ev.StartsAt)))
		}
	} else {
		log.Printf("events: listing external guests of %s: %v", ev.ID, err)
	}
}

// meetURL is the public join link of the event's meeting ("" without one).
func (s *Server) meetURL(ev db.Event) string {
	if ev.MeetingRoom == "" || s.publicURL == "" {
		return ""
	}
	return s.publicURL + "/j/" + ev.MeetingRoom
}
