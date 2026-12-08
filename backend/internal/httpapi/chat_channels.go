package httpapi

import (
	"net/http"
	"strconv"
	"strings"

	"github.com/beskosorg/beskos/backend/internal/db"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

type openGroupDMReq struct {
	Emails []string `json:"emails"`
}

// handleOpenGroupDM opens (or reuses) a GROUP DM (3+ people, including whoever opens it).
func (s *Server) handleOpenGroupDM(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	var req openGroupDMReq
	if !decode(w, r, &req) {
		return
	}
	idset := map[uuid.UUID]bool{mu.ID: true}
	for _, e := range req.Emails {
		u, err := s.q.GetMailUserByEmail(r.Context(), strings.TrimSpace(e))
		if err == nil && u.TenantID == mu.TenantID {
			idset[u.ID] = true
		}
	}
	if len(idset) < 3 {
		writeErr(w, http.StatusBadRequest, "chat.group_min") // 2 people = regular DM (/chat/dm)
		return
	}
	ids := make([]uuid.UUID, 0, len(idset))
	for id := range idset {
		ids = append(ids, id)
	}
	key := dmKeyN(ids)
	ch, err := s.q.GetDMByKey(r.Context(), db.GetDMByKeyParams{TenantID: mu.TenantID, DmKey: key})
	if err != nil {
		ch, err = s.q.CreateChannel(r.Context(), db.CreateChannelParams{
			TenantID: mu.TenantID, Kind: "dm", Name: "", Topic: "", DmKey: key, CreatedBy: mu.ID,
		})
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "chat.create_failed")
			return
		}
		for id := range idset {
			_ = s.q.AddChannelMember(r.Context(), db.AddChannelMemberParams{ChannelID: ch.ID, TenantID: mu.TenantID, UserID: id, Role: "member"})
		}
	}
	name, _ := s.dmOther(r.Context(), ch.ID, mu.ID)
	writeJSON(w, http.StatusOK, map[string]any{"id": ch.ID, "kind": "dm", "name": name, "topic": ""})
}

type createChannelReq struct {
	Name      string `json:"name"`
	Topic     string `json:"topic"`
	Kind      string `json:"kind"`       // public | private
	Listed    *bool  `json:"listed"`     // false = not listed (invite only); default true
	AddPolicy string `json:"add_policy"` // open | restricted; default open
}

func (s *Server) handleCreateChannel(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	var req createChannelReq
	if !decode(w, r, &req) {
		return
	}
	name := strings.TrimSpace(req.Name)
	if name == "" {
		writeErr(w, http.StatusBadRequest, "chat.invalid")
		return
	}
	if s.channelNameTakenOr409(w, r, name, uuid.Nil) {
		return
	}
	kind := "public"
	if req.Kind == "private" {
		kind = "private"
	}
	ch, err := s.q.CreateChannel(r.Context(), db.CreateChannelParams{
		TenantID: mu.TenantID, Kind: kind, Name: name, Topic: req.Topic, DmKey: "", CreatedBy: mu.ID,
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "chat.create_failed")
		return
	}
	// Access: listed (default) and add policy. A private channel is always unlisted.
	listed := kind == "public" && (req.Listed == nil || *req.Listed)
	policy := "open"
	if req.AddPolicy == "restricted" {
		policy = "restricted"
	}
	_ = s.q.UpdateChannelAccess(r.Context(), db.UpdateChannelAccessParams{ID: ch.ID, TenantID: mu.TenantID, Listed: listed, AddPolicy: policy})
	_ = s.q.AddChannelMember(r.Context(), db.AddChannelMemberParams{ChannelID: ch.ID, TenantID: mu.TenantID, UserID: mu.ID, Role: "owner"})
	writeJSON(w, http.StatusCreated, map[string]any{"id": ch.ID, "kind": ch.Kind, "name": ch.Name, "topic": ch.Topic})
}

func (s *Server) handleJoinChannel(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "chat.invalid_id")
		return
	}
	ch, err := s.q.GetChannel(r.Context(), db.GetChannelParams{ID: id, TenantID: mu.TenantID})
	// Self-join only on channels that are public AND listed. Private and unlisted are invite-only.
	if err != nil || ch.Kind != "public" || !ch.Listed {
		writeErr(w, http.StatusNotFound, "chat.not_found")
		return
	}
	if err := s.q.AddChannelMember(r.Context(), db.AddChannelMemberParams{ChannelID: id, TenantID: mu.TenantID, UserID: mu.ID, Role: "member"}); err != nil {
		writeErr(w, http.StatusInternalServerError, "chat.failed")
		return
	}
	s.publish(r.Context(), "members", id, s.channelRecipients(r.Context(), id), map[string]any{"channel_id": id})
	writeJSON(w, http.StatusOK, map[string]string{"status": "joined"})
}

// handleAddMember adds a user (from the same tenant) to the channel. If the policy is "restricted",
// only managers can add; if "open", any member can add.
func (s *Server) handleChatAddMember(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "chat.invalid_id")
		return
	}
	ch, err := s.q.GetChannel(r.Context(), db.GetChannelParams{ID: id, TenantID: mu.TenantID})
	if err != nil || ch.Kind == "dm" {
		writeErr(w, http.StatusNotFound, "chat.not_found")
		return
	}
	// Authorization according to the channel's policy.
	if ch.AddPolicy == "restricted" {
		if _, ok := s.managerOr403(w, r, id); !ok {
			return
		}
	} else if _, ok := s.memberOr403(w, r, id); !ok {
		return
	}
	var req struct {
		Email string `json:"email"`
	}
	if !decode(w, r, &req) {
		return
	}
	target, err := s.q.GetMailUserByEmail(r.Context(), req.Email)
	if err != nil || target.TenantID != mu.TenantID {
		writeErr(w, http.StatusBadRequest, "chat.user_not_found")
		return
	}
	if err := s.q.AddChannelMember(r.Context(), db.AddChannelMemberParams{ChannelID: id, TenantID: mu.TenantID, UserID: target.ID, Role: "member"}); err != nil {
		writeErr(w, http.StatusInternalServerError, "chat.failed")
		return
	}
	s.publish(r.Context(), "members", id, s.channelRecipients(r.Context(), id), map[string]any{"channel_id": id})
	writeJSON(w, http.StatusOK, map[string]string{"status": "added"})
}

// handleRemoveMember removes a member. Managers can remove anyone; a member can leave on their own.
// The owner (created_by) cannot be removed.
func (s *Server) handleChatRemoveMember(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	target, err2 := uuid.Parse(chi.URLParam(r, "userId"))
	if err != nil || err2 != nil {
		writeErr(w, http.StatusBadRequest, "chat.invalid_id")
		return
	}
	ch, err := s.q.GetChannel(r.Context(), db.GetChannelParams{ID: id, TenantID: mu.TenantID})
	if err != nil {
		writeErr(w, http.StatusNotFound, "chat.not_found")
		return
	}
	if ch.CreatedBy == target {
		writeErr(w, http.StatusBadRequest, "chat.cannot_remove_owner")
		return
	}
	if target == mu.ID { // leave the channel
		if _, ok := s.memberOr403(w, r, id); !ok {
			return
		}
	} else if _, ok := s.managerOr403(w, r, id); !ok {
		return
	}
	if err := s.q.RemoveChannelMember(r.Context(), db.RemoveChannelMemberParams{ChannelID: id, UserID: target}); err != nil {
		writeErr(w, http.StatusInternalServerError, "chat.failed")
		return
	}
	// The removed member hears it too: their conversation list drops the channel.
	recipients := append(s.channelRecipients(r.Context(), id), target.String())
	s.publish(r.Context(), "members", id, recipients, map[string]any{"channel_id": id})
	writeJSON(w, http.StatusOK, map[string]string{"status": "removed"})
}

// handleSetMemberRole promotes/demotes a member to manager (managers only). The owner doesn't change.
func (s *Server) handleChatSetMemberRole(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	target, err2 := uuid.Parse(chi.URLParam(r, "userId"))
	if err != nil || err2 != nil {
		writeErr(w, http.StatusBadRequest, "chat.invalid_id")
		return
	}
	if _, ok := s.managerOr403(w, r, id); !ok {
		return
	}
	ch, err := s.q.GetChannel(r.Context(), db.GetChannelParams{ID: id, TenantID: mu.TenantID})
	if err != nil || ch.CreatedBy == target {
		writeErr(w, http.StatusBadRequest, "chat.invalid")
		return
	}
	var req struct {
		Role string `json:"role"`
	}
	if !decode(w, r, &req) {
		return
	}
	role := "member"
	if req.Role == "manager" {
		role = "manager"
	}
	if err := s.q.UpdateMemberRole(r.Context(), db.UpdateMemberRoleParams{ChannelID: id, UserID: target, Role: role}); err != nil {
		writeErr(w, http.StatusInternalServerError, "chat.failed")
		return
	}
	s.publish(r.Context(), "members", id, s.channelRecipients(r.Context(), id), map[string]any{"channel_id": id})
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

// handleUpdateChannel changes name/topic/visibility/policy (managers only).
func (s *Server) handleUpdateChannel(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "chat.invalid_id")
		return
	}
	if _, ok := s.managerOr403(w, r, id); !ok {
		return
	}
	ch, err := s.q.GetChannel(r.Context(), db.GetChannelParams{ID: id, TenantID: mu.TenantID})
	if err != nil || ch.Kind == "dm" {
		writeErr(w, http.StatusNotFound, "chat.not_found")
		return
	}
	var req struct {
		Name      string  `json:"name"`
		Topic     *string `json:"topic"` // absent keeps the current topic; "" clears it
		Listed    *bool   `json:"listed"`
		AddPolicy string  `json:"add_policy"`
	}
	if !decodeLimited(w, r, &req, chatMaxRequestBytes) {
		return
	}
	name := strings.TrimSpace(req.Name)
	if name == "" {
		name = ch.Name
	}
	if name != ch.Name && s.channelNameTakenOr409(w, r, name, id) {
		return
	}
	topic := ch.Topic
	if req.Topic != nil {
		topic = strings.TrimSpace(*req.Topic)
	}
	if tooLongOr413(w, topic, chatMaxBodyRunes) {
		return
	}
	listed := ch.Listed // absent keeps the current visibility, like topic
	if req.Listed != nil {
		listed = *req.Listed
	}
	listed = listed && ch.Kind == "public"
	policy := ch.AddPolicy
	if req.AddPolicy == "open" || req.AddPolicy == "restricted" {
		policy = req.AddPolicy
	}
	if err := s.q.UpdateChannelSettings(r.Context(), db.UpdateChannelSettingsParams{
		ID: id, TenantID: mu.TenantID, Name: name, Topic: topic, Listed: listed, AddPolicy: policy,
	}); err != nil {
		writeErr(w, http.StatusInternalServerError, "chat.failed")
		return
	}
	s.publish(r.Context(), "channel", id, s.channelRecipients(r.Context(), id), map[string]any{"channel_id": id})
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

type openDMReq struct {
	Email string `json:"email"`
}

// handleOpenDM creates (or reopens) the direct conversation with another tenant user.
func (s *Server) handleOpenDM(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	var req openDMReq
	if !decode(w, r, &req) {
		return
	}
	other, err := s.q.GetMailUserByEmail(r.Context(), strings.TrimSpace(req.Email))
	if err != nil || other.TenantID != mu.TenantID {
		writeErr(w, http.StatusNotFound, "chat.user_not_found")
		return
	}
	key := dmKey(mu.ID, other.ID)
	ch, err := s.q.GetDMByKey(r.Context(), db.GetDMByKeyParams{TenantID: mu.TenantID, DmKey: key})
	if err != nil {
		ch, err = s.q.CreateChannel(r.Context(), db.CreateChannelParams{
			TenantID: mu.TenantID, Kind: "dm", Name: "", Topic: "", DmKey: key, CreatedBy: mu.ID,
		})
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "chat.create_failed")
			return
		}
		_ = s.q.AddChannelMember(r.Context(), db.AddChannelMemberParams{ChannelID: ch.ID, TenantID: mu.TenantID, UserID: mu.ID, Role: "member"})
		_ = s.q.AddChannelMember(r.Context(), db.AddChannelMemberParams{ChannelID: ch.ID, TenantID: mu.TenantID, UserID: other.ID, Role: "member"})
	}
	// A DM with oneself carries no name: the client labels it.
	name, isSelf := authorName(other.Name, other.Email), other.ID == mu.ID
	if isSelf {
		name = ""
	}
	writeJSON(w, http.StatusOK, map[string]any{"id": ch.ID, "kind": "dm", "name": name, "topic": "", "is_self": isSelf})
}

func (s *Server) handleListChannelMembers(w http.ResponseWriter, r *http.Request) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "chat.invalid_id")
		return
	}
	if _, ok := s.memberOr403(w, r, id); !ok {
		return
	}
	members, _ := s.q.ListChannelMembers(r.Context(), id)
	out := make([]map[string]any, 0, len(members))
	for _, m := range members {
		out = append(out, map[string]any{"user_id": m.UserID, "email": m.Email, "name": m.Name, "role": m.Role, "status_emoji": m.StatusEmoji, "status_text": m.StatusText, "last_read_at": iso(m.LastReadAt)})
	}
	writeJSON(w, http.StatusOK, out)
}

// handleSearchChannelMembers: members with search (name/email) and pagination — for large channels.
func (s *Server) handleSearchChannelMembers(w http.ResponseWriter, r *http.Request) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "chat.invalid_id")
		return
	}
	if _, ok := s.memberOr403(w, r, id); !ok {
		return
	}
	q := r.URL.Query().Get("q")
	const size = 20
	page := 1
	if p, _ := strconv.Atoi(r.URL.Query().Get("page")); p > 1 {
		page = p
	}
	rows, err := s.q.SearchChannelMembers(r.Context(), db.SearchChannelMembersParams{
		ChannelID: id, Column2: q, Limit: size, Offset: int32((page - 1) * size),
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "chat.failed")
		return
	}
	total, _ := s.q.CountChannelMembers(r.Context(), db.CountChannelMembersParams{ChannelID: id, Column2: q})
	out := make([]map[string]any, 0, len(rows))
	for _, m := range rows {
		out = append(out, map[string]any{"user_id": m.UserID, "email": m.Email, "name": m.Name, "role": m.Role, "status_emoji": m.StatusEmoji, "status_text": m.StatusText})
	}
	writeJSON(w, http.StatusOK, map[string]any{"members": out, "total": total, "page": page})
}
