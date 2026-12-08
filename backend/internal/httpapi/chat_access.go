package httpapi

import (
	"context"
	"net/http"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/beskosorg/beskos/backend/internal/db"
)

// Access checks shared by the chat handlers: who may reference a stored file, which message may
// carry a reply, and whether a channel still accepts posts.

// readableFile returns the stored file when mu may read it, under the same rule as a Drive
// download: mu owns it, or it is shared with mu directly or with the whole organization. A file
// of another tenant is never readable.
func (s *Server) readableFile(ctx context.Context, mu db.MailUser, fileID uuid.UUID) (db.StorageFile, bool) {
	if f, err := s.q.GetStorageFile(ctx, db.GetStorageFileParams{ID: fileID, OwnerUserID: ownerPg(mu)}); err == nil && f.TenantID == mu.TenantID {
		return f, true
	}
	f, err := s.q.GetStorageFileInTenant(ctx, db.GetStorageFileInTenantParams{ID: fileID, TenantID: mu.TenantID})
	if err != nil {
		return db.StorageFile{}, false
	}
	shares, _ := s.q.ListSharesByFile(ctx, db.ListSharesByFileParams{FileID: fileID, TenantID: mu.TenantID})
	if _, has := shareAccess(shares, mu.Email); has {
		return f, true
	}
	return db.StorageFile{}, false
}

// attachableFilesOr403 checks every requested attachment before the message exists: each file
// must be readable by the sender (readableFile), so a message cannot expose a file the sender
// could not open. Answers 400 chat.invalid for a malformed id and 403 chat.file_forbidden for a
// file the sender may not read. The size stored is the file's own; the name falls back to it.
func (s *Server) attachableFilesOr403(w http.ResponseWriter, r *http.Request, in []attachmentDTO) ([]db.AddMessageAttachmentParams, bool) {
	mu := mailUserFrom(r.Context())
	out := make([]db.AddMessageAttachmentParams, 0, len(in))
	for _, a := range in {
		fid, err := uuid.Parse(a.FileID)
		if err != nil {
			writeErr(w, http.StatusBadRequest, "chat.invalid")
			return nil, false
		}
		f, ok := s.readableFile(r.Context(), mu, fid)
		if !ok {
			writeErr(w, http.StatusForbidden, "chat.file_forbidden")
			return nil, false
		}
		name := strings.TrimSpace(a.Name)
		if name == "" {
			name = f.Name
		}
		out = append(out, db.AddMessageAttachmentParams{FileID: fid, Name: name, Size: f.Size})
	}
	return out, true
}

// replyParentOr400 resolves the parent_id of a new message. Empty means a top-level message. A
// parent must be a top-level message of the same channel: threads are one level deep, and a
// reply cannot point into another channel. Answers 400 chat.invalid_parent otherwise.
func (s *Server) replyParentOr400(w http.ResponseWriter, r *http.Request, channelID uuid.UUID, raw string) (pgtype.UUID, bool) {
	if raw == "" {
		return pgtype.UUID{}, true
	}
	pid, err := uuid.Parse(raw)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "chat.invalid_parent")
		return pgtype.UUID{}, false
	}
	mu := mailUserFrom(r.Context())
	p, err := s.q.GetMessage(r.Context(), db.GetMessageParams{ID: pid, TenantID: mu.TenantID})
	if err != nil || p.ChannelID != channelID || p.ParentID.Valid {
		writeErr(w, http.StatusBadRequest, "chat.invalid_parent")
		return pgtype.UUID{}, false
	}
	return pgUUID(pid), true
}

// openChannelOr403 answers 403 chat.channel_archived when the channel is archived: an archived
// channel is read-only. A missing channel answers 404.
func (s *Server) openChannelOr403(w http.ResponseWriter, r *http.Request, channelID uuid.UUID) (db.Channel, bool) {
	mu := mailUserFrom(r.Context())
	ch, err := s.q.GetChannel(r.Context(), db.GetChannelParams{ID: channelID, TenantID: mu.TenantID})
	if err != nil {
		writeErr(w, http.StatusNotFound, "chat.not_found")
		return db.Channel{}, false
	}
	if ch.ArchivedAt.Valid {
		writeErr(w, http.StatusForbidden, "chat.channel_archived")
		return db.Channel{}, false
	}
	return ch, true
}

// chatRoomPrefix names the Meet room of a chat call: "chat-<channelId>".
const chatRoomPrefix = "chat-"

// chatRoomMember reports whether mu may join a Meet room. A room named after a chat channel
// admits only members of that channel (a malformed channel id admits nobody); any other room
// is not a chat room and is left to the meeting's own rules.
func (s *Server) chatRoomMember(ctx context.Context, mu db.MailUser, room string) bool {
	rest, ok := strings.CutPrefix(room, chatRoomPrefix)
	if !ok {
		return true
	}
	id, err := uuid.Parse(rest)
	if err != nil {
		return false
	}
	if _, err := s.q.GetChannel(ctx, db.GetChannelParams{ID: id, TenantID: mu.TenantID}); err != nil {
		return false
	}
	_, err = s.q.GetMembership(ctx, db.GetMembershipParams{ChannelID: id, UserID: mu.ID})
	return err == nil
}
