package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"log"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/beskosorg/beskos/backend/internal/db"
)

// The one path that posts a chat message: a live send, a forward and a scheduled send all go
// through postMessage, so they store, publish and notify alike. Authorization (membership, an
// open channel, a valid parent, readable files) is the caller's, before calling it.

// chatMaxMentions caps the direct mentions stored and notified for one message.
const chatMaxMentions = 100

// chatPost is one message about to be posted.
type chatPost struct {
	Author    db.MailUser
	Channel   db.Channel
	Parent    pgtype.UUID
	Body      string
	Files     []db.AddMessageAttachmentParams
	Mentions  []string       // requested user ids; non-members are dropped
	Forwarded *forwardedFrom // set on a forward
}

// postMessage stores the message with its attachments and mentions, publishes it to the channel
// members and fans out the notifications. It returns the message as the websocket carries it.
func (s *Server) postMessage(ctx context.Context, p chatPost) (messageDTO, error) {
	members, err := s.q.ListChannelMemberPrefs(ctx, p.Channel.ID)
	if err != nil {
		return messageDTO{}, fmt.Errorf("list channel members: %w", err)
	}
	mentions := memberMentions(p.Mentions, members)
	// @channel/@here never apply in a DM, and a forward quotes someone else's text: its @channel
	// does not call the target channel.
	callsAll := p.Forwarded == nil && p.Channel.Kind != "dm"
	atChannel := callsAll && hasMentionToken(p.Body, "channel")
	atHere := callsAll && hasMentionToken(p.Body, "here")
	var fwd json.RawMessage
	if p.Forwarded != nil {
		if fwd, err = json.Marshal(p.Forwarded); err != nil {
			return messageDTO{}, fmt.Errorf("encode forward origin: %w", err)
		}
	}
	msg, err := s.q.CreateMessage(ctx, db.CreateMessageParams{
		TenantID: p.Channel.TenantID, ChannelID: p.Channel.ID, UserID: p.Author.ID, ParentID: p.Parent,
		Body: p.Body, MentionsAll: atChannel || atHere, ForwardedFrom: fwd,
	})
	if err != nil {
		return messageDTO{}, fmt.Errorf("create message: %w", err)
	}
	if len(mentions) > 0 {
		if err := s.q.AddMessageMentions(ctx, db.AddMessageMentionsParams{
			MessageID: msg.ID, UserIds: mentions, TenantID: p.Channel.TenantID,
		}); err != nil {
			log.Printf("chat: store mentions of message %s: %v", msg.ID, err)
		}
	}
	atts := s.attachFiles(ctx, msg.ID, p.Files)
	author := authorName(p.Author.Name, p.Author.Email)
	mentionIDs := make([]string, len(mentions))
	for i, id := range mentions {
		mentionIDs[i] = id.String()
	}
	dto := messageDTO{
		ID: msg.ID.String(), ChannelID: p.Channel.ID.String(), UserID: p.Author.ID.String(), Parent: uuidStr(p.Parent),
		Body: p.Body, Author: author, AuthorEmail: p.Author.Email, CreatedAt: iso(msg.CreatedAt),
		Reactions: []reactionDTO{}, Attachments: atts, Mentions: mentionIDs,
		MentionsAll: atChannel || atHere, ForwardedFrom: p.Forwarded,
	}
	recipients := make([]string, len(members))
	for i, m := range members {
		recipients[i] = m.UserID.String()
	}
	s.publish(ctx, "message", p.Channel.ID, recipients, dto)

	preview := trim(p.Body, 120)
	if preview == "" && len(atts) > 0 {
		preview = "📎 " + atts[0].Name
	}
	s.fanoutMessage(ctx, fanout{
		channel: p.Channel, authorID: p.Author.ID, author: author, messageID: msg.ID, preview: preview,
		mentions: mentions, atChannel: atChannel, atHere: atHere, members: members,
	})
	return dto, nil
}

// attachFiles links each (already checked) file to the message; a failed link is logged and left out.
func (s *Server) attachFiles(ctx context.Context, messageID uuid.UUID, files []db.AddMessageAttachmentParams) []attachmentDTO {
	out := make([]attachmentDTO, 0, len(files))
	for _, a := range files {
		a.MessageID = messageID
		if err := s.q.AddMessageAttachment(ctx, a); err != nil {
			log.Printf("chat: attach file %s to message %s: %v", a.FileID, messageID, err)
			continue
		}
		out = append(out, attachmentDTO{FileID: a.FileID.String(), Name: a.Name, Size: a.Size})
	}
	return out
}
