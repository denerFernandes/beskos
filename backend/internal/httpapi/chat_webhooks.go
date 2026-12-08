package httpapi

import (
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/beskosorg/beskos/backend/internal/db"
)

// Inbound webhooks (bots/integrations): an external POST with {text} becomes a message in the
// channel, with the webhook's name as author (bot). The token is the authorization; no login.
// Creating, listing (which reveals the tokens) and deleting webhooks is for channel managers.

func (s *Server) handleCreateWebhook(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "chat.invalid_id")
		return
	}
	if _, ok := s.managerOr403(w, r, id); !ok {
		return
	}
	if _, ok := s.openChannelOr403(w, r, id); !ok {
		return
	}
	var req struct {
		Name string `json:"name"`
	}
	if !decodeLimited(w, r, &req, chatMaxRequestBytes) {
		return
	}
	name := strings.TrimSpace(req.Name)
	if name == "" {
		name = "Webhook"
	}
	token, err := newLinkToken()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "chat.failed")
		return
	}
	hook, err := s.q.CreateWebhook(r.Context(), db.CreateWebhookParams{TenantID: mu.TenantID, ChannelID: id, Token: token, Name: name, CreatedBy: mu.ID})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "chat.failed")
		return
	}
	writeJSON(w, http.StatusCreated, hook)
}

func (s *Server) handleListWebhooks(w http.ResponseWriter, r *http.Request) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "chat.invalid_id")
		return
	}
	if _, ok := s.managerOr403(w, r, id); !ok {
		return
	}
	hooks, err := s.q.ListWebhooks(r.Context(), id)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "chat.failed")
		return
	}
	if hooks == nil {
		hooks = []db.ChatWebhook{}
	}
	writeJSON(w, http.StatusOK, hooks)
}

func (s *Server) handleDeleteWebhook(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "chat.invalid_id")
		return
	}
	hook, err := s.q.GetWebhook(r.Context(), db.GetWebhookParams{ID: id, TenantID: mu.TenantID})
	if err != nil {
		writeErr(w, http.StatusNotFound, "chat.not_found")
		return
	}
	if _, ok := s.managerOr403(w, r, hook.ChannelID); !ok {
		return
	}
	if err := s.q.DeleteWebhook(r.Context(), db.DeleteWebhookParams{ID: id, TenantID: mu.TenantID}); err != nil {
		writeErr(w, http.StatusInternalServerError, "chat.failed")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
}

// handleInboundWebhook (PUBLIC, rate-limited): receives {text} and publishes it as a bot message in the channel.
func (s *Server) handleInboundWebhook(w http.ResponseWriter, r *http.Request) {
	token := chi.URLParam(r, "token")
	hook, err := s.q.GetWebhookByToken(r.Context(), token)
	if err != nil {
		writeErr(w, http.StatusNotFound, "chat.not_found")
		return
	}
	// An archived channel is read-only for integrations too.
	ch, err := s.q.GetChannel(r.Context(), db.GetChannelParams{ID: hook.ChannelID, TenantID: hook.TenantID})
	if err != nil {
		writeErr(w, http.StatusNotFound, "chat.not_found")
		return
	}
	if ch.ArchivedAt.Valid {
		writeErr(w, http.StatusForbidden, "chat.channel_archived")
		return
	}
	var req struct {
		Text string `json:"text"`
	}
	if !decodeLimited(w, r, &req, chatMaxRequestBytes) {
		return
	}
	body := strings.TrimSpace(req.Text)
	if body == "" {
		writeErr(w, http.StatusBadRequest, "chat.invalid")
		return
	}
	if tooLongOr413(w, body, chatMaxBodyRunes) {
		return
	}
	msg, err := s.q.CreateBotMessage(r.Context(), db.CreateBotMessageParams{
		TenantID: hook.TenantID, ChannelID: hook.ChannelID, UserID: hook.CreatedBy, Body: body, BotName: hook.Name,
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "chat.send_failed")
		return
	}
	dto := messageDTO{
		ID: msg.ID.String(), ChannelID: hook.ChannelID.String(), UserID: hook.CreatedBy.String(), Parent: "",
		Body: body, Author: hook.Name, BotName: hook.Name, CreatedAt: iso(msg.CreatedAt),
		Reactions: []reactionDTO{}, Attachments: []attachmentDTO{}, Mentions: []string{},
	}
	s.publish(r.Context(), "message", hook.ChannelID, s.channelRecipients(r.Context(), hook.ChannelID), dto)
	writeJSON(w, http.StatusOK, map[string]string{"status": "posted"})
}
