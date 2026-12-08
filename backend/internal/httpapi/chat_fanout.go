package httpapi

import (
	"context"

	"github.com/google/uuid"

	"github.com/beskosorg/beskos/backend/internal/db"
)

// fanout is one posted message, as the notification fan-out needs it.
type fanout struct {
	channel           db.Channel
	authorID          uuid.UUID
	author            string
	messageID         uuid.UUID
	preview           string
	mentions          []uuid.UUID // channel members mentioned directly
	atChannel, atHere bool
	members           []db.ListChannelMemberPrefsRow
}

// Push kinds the service worker translates; title and body stay as an English fallback.
const (
	pushKindMention        = "mention"
	pushKindChannelMention = "channel_mention"
	pushKindDM             = "dm"
	pushKindMessage        = "message"
	pushKindReminder       = "reminder"
)

// push builds the structured Web Push payload of this message.
func (f fanout) push(kind, title string) pushPayload {
	return pushPayload{
		Kind: kind, Title: title, Body: f.preview, Link: chatLink(f.channel.ID),
		SenderName: f.author, ChannelName: f.channel.Name,
		ChannelID: f.channel.ID.String(), MessageID: f.messageID.String(),
	}
}

// fanoutMessage fires the notifications for a new message: personal mentions, @channel/@here, and
// the plain "message" push. Dedup per person; never the author. notif_pref "none" gets nothing;
// "mentions" gets only the mentions; "all" also gets the plain push, in a channel or a DM.
func (s *Server) fanoutMessage(ctx context.Context, f fanout) {
	notified := map[uuid.UUID]bool{f.authorID: true}
	pref := make(map[uuid.UUID]string, len(f.members))
	for _, m := range f.members {
		pref[m.UserID] = m.NotifPref
	}
	tenantID, link := f.channel.TenantID, chatLink(f.channel.ID)

	// 1) Personal mentions: already restricted to channel members by the caller.
	for _, tid := range f.mentions {
		if notified[tid] || pref[tid] == "none" {
			continue
		}
		s.notifyWithPush(ctx, tenantID, tid, "chat_mention", f.author+" mentioned you", f.preview, link,
			map[string]string{"actor": f.author}, f.push(pushKindMention, f.author+" mentioned you"))
		notified[tid] = true
	}

	// 2) @channel (all members) and @here (only those online). The caller never sets them in a DM.
	if f.atChannel || f.atHere {
		online := map[string]bool{}
		if !f.atChannel && s.hub != nil {
			ids := make([]uuid.UUID, len(f.members))
			for i, m := range f.members {
				ids[i] = m.UserID
			}
			for _, o := range s.hub.OnlineAmong(ctx, ids) {
				online[o] = true
			}
		}
		label := "@here"
		if f.atChannel {
			label = "@channel"
		}
		title := f.author + " called " + label + " in #" + f.channel.Name
		for _, m := range f.members {
			if notified[m.UserID] || m.NotifPref == "none" {
				continue
			}
			if !f.atChannel && !online[m.UserID.String()] {
				continue // @here alone: only those online
			}
			s.notifyWithPush(ctx, tenantID, m.UserID, "chat_mention", title, f.preview, link,
				map[string]string{"actor": f.author, "at": label, "channel": f.channel.Name},
				f.push(pushKindChannelMention, title))
			notified[m.UserID] = true
		}
	}

	// 3) Plain message: push only, for whoever chose "all".
	for _, m := range f.members {
		if notified[m.UserID] || m.NotifPref != "all" {
			continue
		}
		kind, title := pushKindDM, f.author
		if f.channel.Kind != "dm" {
			kind, title = pushKindMessage, f.author+" in #"+f.channel.Name
		}
		s.sendWebPush(ctx, m.UserID, f.push(kind, title))
	}
}

// memberMentions keeps the requested mention ids that are channel members, deduplicated and
// capped. A non-member id (or another tenant's) is dropped: it would notify someone who cannot
// read the channel.
func memberMentions(requested []string, members []db.ListChannelMemberPrefsRow) []uuid.UUID {
	isMember := make(map[uuid.UUID]bool, len(members))
	for _, m := range members {
		isMember[m.UserID] = true
	}
	seen := map[uuid.UUID]bool{}
	out := []uuid.UUID{}
	for _, raw := range requested {
		id, err := uuid.Parse(raw)
		if err != nil || seen[id] || !isMember[id] {
			continue
		}
		seen[id] = true
		out = append(out, id)
		if len(out) == chatMaxMentions {
			break
		}
	}
	return out
}
