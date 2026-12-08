package httpapi

import (
	"context"
	"encoding/json"
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/beskosorg/beskos/backend/internal/chat"
	"github.com/beskosorg/beskos/backend/internal/db"
)

// The note of a meeting: created on first use, shared with whoever was in the meeting.
//
// AUTOMATIC SHARING RUNS ON EVERY FETCH, not once at creation. People join late, and someone who
// arrives ten minutes in would otherwise never receive the note they helped write. Re-running is
// cheap and only ever ADDS people: the grant insert does nothing on conflict, so a role the owner
// changed by hand stays, and a person the owner removed is recorded in note_grant_revocations and
// skipped.
//
// Only participants of THIS organisation get a grant. An external guest has no account to grant to;
// the host sends them the notes by e-mail, which is the existing button in the panel.

// handleMeetingNote returns the meeting's note, creating and sharing it as needed.
func (s *Server) handleMeetingNote(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	meetingID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "meet.invalid_id")
		return
	}
	// Being able to open the room is what earns the note. The check is the meeting's, not the
	// note's: the note may not exist yet, and its grants are derived from this very membership.
	if !s.inMeeting(r.Context(), meetingID, mu) {
		writeErr(w, http.StatusNotFound, "meet.not_found")
		return
	}

	note, err := s.q.GetOrCreateMeetingNote(r.Context(), db.GetOrCreateMeetingNoteParams{
		MeetingID: meetingID, TenantID: mu.TenantID,
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "notes.create_failed")
		return
	}
	// Failing to share is not failing to open: the note still exists and the person asking is in the
	// meeting, so they can read it. Losing the note over a grant that can be retried would be worse.
	if err := s.q.SyncMeetingNoteGrants(r.Context(), db.SyncMeetingNoteGrantsParams{
		NoteID: note.ID, TenantID: mu.TenantID,
	}); err != nil {
		log.Printf("notes: sharing meeting note %s: %v", note.ID, err)
	}

	full, err := s.q.GetNote(r.Context(), db.GetNoteParams{UserID: mu.ID, NoteID: note.ID, TenantID: mu.TenantID})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "notes.failed")
		return
	}
	writeJSON(w, http.StatusOK, full)
}

// inMeeting reports whether this person belongs to the meeting -- owner, invited, or recorded as
// having joined. The webhook records the last case, so someone who walked in from a link counts.
func (s *Server) inMeeting(ctx context.Context, meetingID uuid.UUID, mu db.MailUser) bool {
	m, err := s.q.GetMeetingInTenant(ctx, db.GetMeetingInTenantParams{ID: meetingID, TenantID: mu.TenantID})
	if err != nil {
		return false
	}
	if m.OwnerUserID == mu.ID {
		return true
	}
	parts, err := s.q.ListParticipants(ctx, meetingID)
	if err != nil {
		return false
	}
	for _, p := range parts {
		if p.UserID.Valid && p.UserID.Bytes == mu.ID {
			return true
		}
	}
	return false
}

// handleSendMeetNotes emails the meeting's note to the participants. Only a host can trigger it.
func (s *Server) handleSendMeetNotes(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "meet.invalid_id")
		return
	}
	m, ok := s.meetingAsHost(r.Context(), id, mu)
	if !ok {
		writeErr(w, http.StatusForbidden, "meet.not_host")
		return
	}
	note, err := s.q.GetNoteByMeeting(r.Context(), db.GetNoteByMeetingParams{
		MeetingID: pgtype.UUID{Bytes: m.ID, Valid: true}, TenantID: mu.TenantID,
	})
	if err != nil || strings.TrimSpace(note.BodyText) == "" {
		// An empty note sends nothing.
		writeErr(w, http.StatusBadRequest, "meet.no_notes")
		return
	}
	if s.email == nil {
		writeErr(w, http.StatusServiceUnavailable, "meet.email_disabled")
		return
	}
	people, _ := s.q.ListParticipants(r.Context(), m.ID)
	sent, failed := s.mailNotes(r.Context(), m, note.BodyText, people)
	writeJSON(w, http.StatusOK, map[string]any{"sent": sent, "failed": failed})
}

// meetingNoteEvent is the payload of the "notes" socket event, sent on every save of a meeting's
// note. body is the plain text the meeting panel shows; body_json is the rich body.
type meetingNoteEvent struct {
	NoteID    string          `json:"note_id"`
	Title     string          `json:"title"`
	Body      string          `json:"body"`
	BodyJSON  json.RawMessage `json:"body_json"`
	UpdatedAt time.Time       `json:"updated_at"`
}

// publishMeetingNote pushes a saved meeting note to the meeting's owner and participants with an
// account, except the author. Ordinary notes publish nothing. Without the hub it does nothing.
func (s *Server) publishMeetingNote(ctx context.Context, n db.Note, author uuid.UUID) {
	if s.hub == nil || !n.MeetingID.Valid {
		return
	}
	ids, err := s.q.ListMeetingNoteRecipients(ctx, db.ListMeetingNoteRecipientsParams{NoteID: n.ID, TenantID: n.TenantID})
	if err != nil {
		log.Printf("notes: recipients of meeting note %s: %v", n.ID, err)
		return
	}
	rcpt := noteRecipients(ids, author)
	if len(rcpt) == 0 {
		return
	}
	payload, err := json.Marshal(meetingNoteEvent{
		NoteID: n.ID.String(), Title: n.Title, Body: n.BodyText, BodyJSON: n.BodyJson, UpdatedAt: n.UpdatedAt,
	})
	if err != nil {
		return
	}
	meetingID := uuid.UUID(n.MeetingID.Bytes)
	s.hub.Publish(ctx, chat.Event{Type: "notes", ChannelID: meetingID.String(), Recipients: rcpt, Payload: payload})
}

// noteRecipients turns the user ids into the hub's recipient list, without the author and duplicates.
func noteRecipients(ids []uuid.UUID, author uuid.UUID) []string {
	seen := make(map[uuid.UUID]bool, len(ids))
	out := make([]string, 0, len(ids))
	for _, id := range ids {
		if id == author || id == uuid.Nil || seen[id] {
			continue
		}
		seen[id] = true
		out = append(out, id.String())
	}
	return out
}
