package httpapi

import (
	"context"
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/beskosorg/beskos/backend/internal/db"
	"github.com/beskosorg/beskos/backend/internal/notify"
)

// Invitees / RSVP. The owner invites colleagues (event_invites); the event enters their calendar
// and each of them responds. eventOut adds to the event whether I'm invited (not owner) and my
// response.
type eventOut struct {
	db.Event
	Invited bool   `json:"invited"`
	MyRsvp  string `json:"my_rsvp,omitempty"`
	// Attendees show up on the calendar cards (avatar/initials + name/email tooltip).
	Attendees []eventAttendee `json:"attendees,omitempty"`
}

type eventAttendee struct {
	Name   string `json:"name"`
	Email  string `json:"email"`
	Avatar string `json:"avatar,omitempty"`
	Status string `json:"status,omitempty"` // invited | accepted | declined | maybe
}

// syncInvites makes the event's internal invitees match inviteeIDs (only valid colleagues from the
// tenant). A nil list leaves the invitees untouched, so a partial update (for example a drag that
// only moves the time) keeps them. Invitees who stay keep their RSVP; only new ones are notified.
// Returns the invitees that were added.
func (s *Server) syncInvites(ctx context.Context, ev db.Event, actor db.MailUser, inviteeIDs []string) map[uuid.UUID]bool {
	added := map[uuid.UUID]bool{}
	if inviteeIDs == nil {
		return added
	}
	cur, err := s.q.ListEventInvites(ctx, ev.ID)
	if err != nil {
		log.Printf("events: listing invitees of %s: %v", ev.ID, err)
		return added
	}
	prev := make([]uuid.UUID, 0, len(cur))
	for _, i := range cur {
		prev = append(prev, i.UserID)
	}
	add, remove := diffInvites(prev, parseInviteeIDs(inviteeIDs, actor.ID))
	for _, uid := range remove {
		if err := s.q.DeleteEventInvite(ctx, db.DeleteEventInviteParams{EventID: ev.ID, TenantID: ev.TenantID, UserID: uid}); err != nil {
			log.Printf("events: removing invitee %s from %s: %v", uid, ev.ID, err)
		}
	}
	for _, uid := range add {
		if _, err := s.q.GetMailUserInTenant(ctx, db.GetMailUserInTenantParams{ID: uid, TenantID: actor.TenantID}); err != nil {
			continue // not from the tenant: never invite blindly
		}
		if err := s.q.AddEventInvite(ctx, db.AddEventInviteParams{EventID: ev.ID, TenantID: actor.TenantID, UserID: uid}); err != nil {
			log.Printf("events: adding invitee %s to %s: %v", uid, ev.ID, err)
			continue
		}
		added[uid] = true
		s.notifyUser(ctx, actor.TenantID, uid, "event_invite",
			"Invitation: "+ev.Title, actor.Name+" invited you — "+ev.StartsAt.UTC().Format(time.RFC3339), eventLink(ev.ID, ev.StartsAt), uuid.Nil,
			map[string]string{"actor": actor.Name, "title": ev.Title, "when": ev.StartsAt.UTC().Format(time.RFC3339)})
	}
	return added
}

// parseInviteeIDs turns the requested ids into unique UUIDs, dropping invalid ones and the actor.
func parseInviteeIDs(raw []string, actor uuid.UUID) []uuid.UUID {
	out := make([]uuid.UUID, 0, len(raw))
	seen := map[uuid.UUID]bool{}
	for _, r := range raw {
		uid, err := uuid.Parse(r)
		if err != nil || uid == actor || seen[uid] {
			continue
		}
		seen[uid] = true
		out = append(out, uid)
	}
	return out
}

// diffInvites returns the ids to add (wanted, not present) and to remove (present, not wanted).
func diffInvites(prev, want []uuid.UUID) (add, remove []uuid.UUID) {
	had := make(map[uuid.UUID]bool, len(prev))
	for _, id := range prev {
		had[id] = true
	}
	keep := make(map[uuid.UUID]bool, len(want))
	for _, id := range want {
		keep[id] = true
		if !had[id] {
			add = append(add, id)
		}
	}
	for _, id := range prev {
		if !keep[id] {
			remove = append(remove, id)
		}
	}
	return add, remove
}

// canViewEventGuests reports whether the user may see the event's guest list: the event must be in
// the user's tenant and the user must be its owner or one of its invitees.
func (s *Server) canViewEventGuests(ctx context.Context, mu db.MailUser, id uuid.UUID) bool {
	ev, err := s.q.GetEventInTenant(ctx, db.GetEventInTenantParams{ID: id, TenantID: mu.TenantID})
	if err != nil {
		return false
	}
	if ev.OwnerUserID.Valid && uuid.UUID(ev.OwnerUserID.Bytes) == mu.ID {
		return true
	}
	invited, err := s.q.IsEventInvitee(ctx, db.IsEventInviteeParams{EventID: id, TenantID: mu.TenantID, UserID: mu.ID})
	return err == nil && invited
}

// handleRSVP: the invitee responds to the event (accepted|declined|maybe|pending). Notifies the owner.
func (s *Server) handleEventRSVP(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "events.invalid_id")
		return
	}
	var req struct {
		Status string `json:"status"`
	}
	if !decode(w, r, &req) {
		return
	}
	valid := map[string]bool{"accepted": true, "declined": true, "maybe": true, "pending": true}
	if !valid[req.Status] {
		writeErr(w, http.StatusBadRequest, "events.invalid_rsvp")
		return
	}
	// Only whoever was invited can respond (the invite proves the right to respond).
	inv, err := s.q.GetEventInvite(r.Context(), db.GetEventInviteParams{EventID: id, UserID: mu.ID})
	if err != nil {
		writeErr(w, http.StatusNotFound, "events.not_invited")
		return
	}
	_ = s.q.SetInviteStatus(r.Context(), db.SetInviteStatusParams{EventID: id, UserID: mu.ID, Status: req.Status})
	// Notifies the owner of the response.
	if ev, err := s.q.GetEventInTenant(r.Context(), db.GetEventInTenantParams{ID: id, TenantID: mu.TenantID}); err == nil && ev.OwnerUserID.Valid {
		s.notifyUser(r.Context(), mu.TenantID, uuid.UUID(ev.OwnerUserID.Bytes), "event_rsvp",
			"RSVP: "+ev.Title, mu.Name+" replied: "+req.Status, eventLink(ev.ID, ev.StartsAt), uuid.Nil,
			map[string]string{"actor": mu.Name, "title": ev.Title, "status": req.Status})
	}
	_ = inv
	writeJSON(w, http.StatusOK, map[string]string{"status": req.Status})
}

// handleEventInvites lists the invitees and their statuses (owner or invitee can view).
func (s *Server) handleEventInvites(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "events.invalid_id")
		return
	}
	if !s.canViewEventGuests(r.Context(), mu, id) {
		writeErr(w, http.StatusNotFound, "events.not_found")
		return
	}
	rows, err := s.q.ListEventInvites(r.Context(), id)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "events.failed")
		return
	}
	writeJSON(w, http.StatusOK, orEmpty(rows))
}

// invitedToEvent converts the invitee-list row into a db.Event (to reuse the expansion logic).
func invitedToEvent(iv db.ListInvitedEventsRow) db.Event {
	return db.Event{
		ID: iv.ID, TenantID: iv.TenantID, OwnerUserID: iv.OwnerUserID, Title: iv.Title,
		Description: iv.Description, Location: iv.Location, Color: iv.Color, StartsAt: iv.StartsAt,
		EndsAt: iv.EndsAt, SourceEmailID: iv.SourceEmailID, CreatedAt: iv.CreatedAt, Tags: iv.Tags,
		MeetingRoom: iv.MeetingRoom, RemindMinutes: iv.RemindMinutes, Reminded: iv.Reminded,
		AllDay: iv.AllDay, Recur: iv.Recur, RecurUntil: iv.RecurUntil,
	}
}

// invitedOccurrences expands (if recurring) or filters by the interval an event I was invited to.
func invitedOccurrences(iv db.ListInvitedEventsRow, from, to time.Time) []eventOut {
	m := invitedToEvent(iv)
	var evs []db.Event
	if m.Recur != "" {
		evs = expandRecurrence(m, from, to)
	} else if m.StartsAt.Before(to) && m.EndsAt.After(from) {
		evs = []db.Event{m}
	}
	out := make([]eventOut, 0, len(evs))
	for _, e := range evs {
		out = append(out, eventOut{Event: e, Invited: true, MyRsvp: iv.MyRsvp})
	}
	return out
}

// syncExternals rewrites the EXTERNAL invitees (emails from outside the organization) and sends
// the invite by email to the NEW ones (best-effort: without SMTP configured, it just records them).
// Minimal email validation; duplicates and empty entries are ignored. A nil list leaves them
// untouched. Returns the addresses that were added.
func (s *Server) syncExternals(ctx context.Context, ev db.Event, actor db.MailUser, emails []string) map[string]bool {
	added := map[string]bool{}
	if emails == nil {
		return added
	}
	cur, err := s.q.ListEventExternals(ctx, ev.ID)
	if err != nil {
		log.Printf("events: listing external guests of %s: %v", ev.ID, err)
		return added
	}
	prev := map[string]bool{}
	for _, e := range cur {
		prev[e] = true
	}
	if err := s.q.DeleteEventExternals(ctx, ev.ID); err != nil {
		log.Printf("events: clearing external guests of %s: %v", ev.ID, err)
		return added
	}
	seen := map[string]bool{}
	for _, raw := range emails {
		email := strings.ToLower(strings.TrimSpace(raw))
		if email == "" || seen[email] || !strings.Contains(email, "@") || len(email) > 254 {
			continue
		}
		seen[email] = true
		if err := s.q.AddEventExternal(ctx, db.AddEventExternalParams{
			EventID: ev.ID, TenantID: ev.TenantID, Email: email,
		}); err != nil {
			log.Printf("events: adding external guest to %s: %v", ev.ID, err)
			continue
		}
		if !prev[email] {
			// People from OUTSIDE the organization have no app to receive the notification in: for
			// them, we send an email. Whoever is internal is invited by `syncInvites` and gets an
			// in-app notification.
			added[email] = true
			s.sendMsg(email, notify.EventInvite(actor.Language, actorName(actor), ev.Title,
				externalWhen(ev.StartsAt), ev.Location, s.meetURL(ev)))
		}
	}
	return added
}

// handleEventExternals returns the event's external invitees (for the edit modal).
func (s *Server) handleEventExternals(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "events.invalid_id")
		return
	}
	if !s.canViewEventGuests(r.Context(), mu, id) {
		writeErr(w, http.StatusNotFound, "events.not_found")
		return
	}
	emails, err := s.q.ListEventExternals(r.Context(), id)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "events.failed")
		return
	}
	writeJSON(w, http.StatusOK, orEmpty(emails))
}
