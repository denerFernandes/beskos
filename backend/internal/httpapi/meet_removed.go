package httpapi

import (
	"context"
	"log/slog"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/beskosorg/beskos/backend/internal/db"
)

// Removed participants: a host's kick keeps the identity out of the meeting until the room
// closes. The join refuses a new token, an admitted lobby knock is denied, and a connection made
// with a token issued before the kick is removed again when LiveKit reports it.

// removeFromMeeting records the identity as removed from m and denies its lobby knocks.
func (s *Server) removeFromMeeting(ctx context.Context, m db.Meeting, identity string, by uuid.UUID) error {
	if err := s.q.AddRemovedParticipant(ctx, db.AddRemovedParticipantParams{
		MeetingID: m.ID, TenantID: m.TenantID, Identity: identity,
		RemovedBy: pgtype.UUID{Bytes: by, Valid: true},
	}); err != nil {
		return err
	}
	return s.q.DenyKnocksForIdentity(ctx, db.DenyKnocksForIdentityParams{
		MeetingID: m.ID, TenantID: m.TenantID, Identity: identity,
	})
}

// removedFromMeeting reports whether the identity was removed from m in the current session.
// The owner is never kept out of their own meeting.
func (s *Server) removedFromMeeting(ctx context.Context, m db.Meeting, identity string) bool {
	if identity == m.OwnerUserID.String() {
		return false
	}
	removed, err := s.q.IsParticipantRemoved(ctx, db.IsParticipantRemovedParams{MeetingID: m.ID, Identity: identity})
	if err != nil {
		slog.Error("meet: removed check", "meeting", m.ID, "err", err)
		return false
	}
	return removed
}

// enforceRemoval disconnects an identity that joined a room it was removed from (it held a token
// issued before the kick).
func (s *Server) enforceRemoval(ctx context.Context, room, identity string) {
	if room == "" || identity == "" {
		return
	}
	removed, err := s.q.IsRemovedFromRoom(ctx, db.IsRemovedFromRoomParams{RoomName: room, Identity: identity})
	if err != nil || !removed {
		return
	}
	if _, err := s.meet.roomAPI(ctx, "RemoveParticipant",
		map[string]any{"room": room, "identity": identity}, room); err != nil {
		slog.Error("meet: remove returning participant", "room", room, "identity", identity, "err", err)
	}
}

// roomClosed ends the room's session: open recordings are queued for assembly and the removed
// list is cleared, so the next meeting held in the room starts clean.
func (s *Server) roomClosed(ctx context.Context, room string) {
	if err := s.q.SetMeetingEnded(ctx, room); err != nil {
		slog.Error("meet: mark meeting ended", "room", room, "err", err)
	}
	s.finishRoomRecordings(ctx, room)
	if err := s.q.ClearRemovedParticipantsForRoom(ctx, room); err != nil {
		slog.Error("meet: clear removed participants", "room", room, "err", err)
	}
}
