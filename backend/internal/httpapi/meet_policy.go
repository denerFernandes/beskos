package httpapi

import (
	"context"
	"encoding/json"
	"log/slog"

	"github.com/beskosorg/beskos/backend/internal/db"
)

// roomPolicy is what the organizer grants to participants (Meet-style controls).
type roomPolicy struct{ Mic, Cam, Share, Chat bool }

func fullPolicy() roomPolicy { return roomPolicy{true, true, true, true} }

// meetingPolicy is the room's policy (what applies to participants and guests; hosts get
// fullPolicy).
func meetingPolicy(m db.Meeting) roomPolicy {
	return roomPolicy{Mic: m.AllowMic, Cam: m.AllowCam, Share: m.AllowShare, Chat: m.AllowChat}
}

// sources translates the policy into the token's publishable sources (lowercase names, grant format).
func (p roomPolicy) sources() []string {
	s := []string{}
	if p.Mic {
		s = append(s, "microphone")
	}
	if p.Cam {
		s = append(s, "camera")
	}
	if p.Share {
		s = append(s, "screen_share", "screen_share_audio")
	}
	return s
}

// grant builds the videoGrant from the policy. WARNING: in LiveKit, an empty/absent
// canPublishSources means "all sources"; so if nothing is allowed, we deny canPublish entirely.
func (p roomPolicy) grant(room string) videoGrant {
	// CanPublishData is always true: the data channel is app-controlled (chat "typing" + presentation —
	// slides/pen/laser). Without this, a non-organizer presenter couldn't broadcast the
	// presentation to the others. The annotation permission is applied client-side by the presenter.
	g := videoGrant{Room: room, RoomJoin: true, CanSubscribe: true, CanPublishData: true}
	srcs := p.sources()
	switch {
	case len(srcs) == 0:
		g.CanPublish = false
	case p.Mic && p.Cam && p.Share:
		g.CanPublish = true // everything allowed: omit the list
	default:
		g.CanPublish = true
		g.CanPublishSources = srcs
	}
	return g
}

// metadata is the participant metadata the client reads for the flags it enforces itself.
func (p roomPolicy) metadata() string {
	b, _ := json.Marshal(map[string]bool{"chat": p.Chat})
	return string(b)
}

// protoSources translates the policy into the protobuf TrackSource enum (used in UpdateParticipant).
func (p roomPolicy) protoSources() []string {
	s := []string{}
	if p.Mic {
		s = append(s, "MICROPHONE")
	}
	if p.Cam {
		s = append(s, "CAMERA")
	}
	if p.Share {
		s = append(s, "SCREEN_SHARE", "SCREEN_SHARE_AUDIO")
	}
	return s
}

// permission is the UpdateParticipant permission for the policy. canPublishData is ALWAYS true
// (same as the token grant): the data channel also carries the presentation, so chat on/off
// travels in the metadata instead.
func (p roomPolicy) permission() map[string]any {
	perm := map[string]any{"canSubscribe": true, "canPublishData": true}
	if srcs := p.protoSources(); len(srcs) == 0 {
		perm["canPublish"] = false
	} else {
		perm["canPublish"] = true
		perm["canPublishSources"] = srcs
	}
	return perm
}

// updateParticipant applies a policy to one connected participant (permissions and metadata).
func (m *meet) updateParticipant(ctx context.Context, room, identity string, p roomPolicy) error {
	_, err := m.roomAPI(ctx, "UpdateParticipant", map[string]any{
		"room": room, "identity": identity, "permission": p.permission(), "metadata": p.metadata(),
	}, room)
	return err
}

// applyPolicy applies the policy to those ALREADY connected (the token only applies to those who
// join afterward). Hosts (owner and co-hosts) keep the full grants.
func (m *meet) applyPolicy(ctx context.Context, room string, hosts map[string]bool, p roomPolicy) error {
	out, err := m.roomAPI(ctx, "ListParticipants", map[string]any{"room": room}, room)
	if err != nil {
		return err
	}
	var lp struct {
		Participants []struct {
			Identity string `json:"identity"`
		} `json:"participants"`
	}
	if err := json.Unmarshal(out, &lp); err != nil {
		return err
	}
	for _, pt := range lp.Participants {
		if hosts[pt.Identity] {
			continue
		}
		if err := m.updateParticipant(ctx, room, pt.Identity, p); err != nil {
			return err
		}
	}
	return nil
}

// hostIdentities returns the LiveKit identities of the meeting's hosts: the owner and co-hosts.
func (s *Server) hostIdentities(ctx context.Context, m db.Meeting) map[string]bool {
	hosts := map[string]bool{m.OwnerUserID.String(): true}
	cohosts, err := s.q.ListCohostIDs(ctx, m.ID)
	if err != nil {
		slog.Error("meet: list co-hosts", "meeting", m.ID, "err", err)
	}
	for _, c := range cohosts {
		hosts[c.String()] = true
	}
	return hosts
}

// syncHostGrants gives a connected participant the grants matching their role right away: full
// for a host, the room policy otherwise. Someone not in the room picks it up from the next token.
func (s *Server) syncHostGrants(ctx context.Context, m db.Meeting, identity string, host bool) {
	if s.meet == nil || s.meet.httpURL == "" {
		return
	}
	p := meetingPolicy(m)
	if host {
		p = fullPolicy()
	}
	if err := s.meet.updateParticipant(ctx, m.RoomName, identity, p); err != nil {
		// LiveKit answers not_found when the person is not connected; the next join applies it.
		slog.Info("meet: update participant grants", "room", m.RoomName, "identity", identity, "err", err)
	}
}
