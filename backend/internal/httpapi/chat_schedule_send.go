package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"

	"github.com/google/uuid"

	"github.com/beskosorg/beskos/backend/internal/db"
)

// Posting a due scheduled message, for the worker. It goes through postMessage, the live send's
// own path, so attachments, mentions, the websocket payload and notifications are identical.

// ErrScheduledTaken reports that another worker already claimed the scheduled message.
var ErrScheduledTaken = errors.New("scheduled message already taken")

// SendScheduledMessage posts one due scheduled message. The row is claimed (deleted) first, so two
// workers or a retry never post it twice. A message whose author left the channel, or whose
// channel was archived, since it was scheduled is dropped and the author gets an in-app
// notification; so is one whose post fails after the claim. The returned error is for the
// caller's failure streak; the author has already been told.
func (s *Server) SendScheduledMessage(ctx context.Context, sm db.ScheduledMessage) error {
	author, err := s.q.GetUserByID(ctx, sm.UserID)
	if err != nil {
		return fmt.Errorf("load author of scheduled message %s: %w", sm.ID, err)
	}
	ch, err := s.q.GetChannel(ctx, db.GetChannelParams{ID: sm.ChannelID, TenantID: sm.TenantID})
	if err != nil {
		return fmt.Errorf("load channel of scheduled message %s: %w", sm.ID, err)
	}
	n, err := s.q.PurgeScheduledMessage(ctx, sm.ID)
	if err != nil {
		return fmt.Errorf("claim scheduled message %s: %w", sm.ID, err)
	}
	if n == 0 {
		return ErrScheduledTaken
	}
	if reason := s.scheduledDropReason(ctx, sm, ch); reason != "" {
		log.Printf("sched-msg: dropped %s (%s): author %s, channel %s", sm.ID, reason, sm.UserID, sm.ChannelID)
		s.notifyScheduledDropped(ctx, author, sm, ch, reason)
		return nil
	}
	mentions := make([]string, len(sm.Mentions))
	for i, id := range sm.Mentions {
		mentions[i] = id.String()
	}
	if _, err := s.postMessage(ctx, chatPost{
		Author: author, Channel: ch, Parent: sm.ParentID, Body: sm.Body,
		Files: s.scheduledFiles(ctx, author, sm), Mentions: mentions,
	}); err != nil {
		s.notifyScheduledDropped(ctx, author, sm, ch, "failed")
		return fmt.Errorf("post scheduled message %s: %w", sm.ID, err)
	}
	return nil
}

// scheduledDropReason re-checks what a live send checks: an open channel the author still belongs
// to. "" means the message may be posted.
func (s *Server) scheduledDropReason(ctx context.Context, sm db.ScheduledMessage, ch db.Channel) string {
	if ch.ArchivedAt.Valid {
		return "archived"
	}
	if _, err := s.q.GetMembership(ctx, db.GetMembershipParams{ChannelID: ch.ID, UserID: sm.UserID}); err != nil {
		return "not_member"
	}
	return ""
}

// scheduledFiles re-checks every stored attachment against the author's access now: a file the
// author can no longer read is left out of the message.
func (s *Server) scheduledFiles(ctx context.Context, author db.MailUser, sm db.ScheduledMessage) []db.AddMessageAttachmentParams {
	var atts []attachmentDTO
	if len(sm.Attachments) > 0 {
		if err := json.Unmarshal(sm.Attachments, &atts); err != nil {
			log.Printf("sched-msg: unreadable attachments of %s: %v", sm.ID, err)
			return nil
		}
	}
	out := make([]db.AddMessageAttachmentParams, 0, len(atts))
	for _, a := range atts {
		fid, err := uuid.Parse(a.FileID)
		if err != nil {
			continue
		}
		f, ok := s.readableFile(ctx, author, fid)
		if !ok {
			log.Printf("sched-msg: %s: file %s is no longer readable by the author, left out", sm.ID, fid)
			continue
		}
		name := a.Name
		if name == "" {
			name = f.Name
		}
		out = append(out, db.AddMessageAttachmentParams{FileID: fid, Name: name, Size: f.Size})
	}
	return out
}

// notifyScheduledDropped tells the author their scheduled message was not posted. args.reason is
// archived | not_member | failed; args.channel is the channel name, or the DM's display name.
func (s *Server) notifyScheduledDropped(ctx context.Context, author db.MailUser, sm db.ScheduledMessage, ch db.Channel, reason string) {
	channel := ch.Name
	if ch.Kind == "dm" {
		channel = s.dmLabels(ctx, author)[ch.ID].name
	}
	// The conversation opens only when the author can still write there; otherwise the chat home.
	link := "/mail/chat"
	if reason == "failed" {
		link = chatLink(ch.ID)
	}
	s.notifyUser(ctx, sm.TenantID, sm.UserID, "chat_schedule_dropped", "Scheduled message not sent",
		trim(sm.Body, 120), link, uuid.Nil, map[string]string{"channel": channel, "reason": reason})
}
