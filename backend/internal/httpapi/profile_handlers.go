package httpapi

import (
	"net/http"
	"strings"

	"github.com/beskosorg/beskos/backend/internal/db"
)

// User profile (avatar menu): name, job title, phone, photo, and self-service password change.
// PERSONAL security (MFA) uses the existing /mfa/* endpoints.

const maxAvatarBytes = 150 << 10 // a ~128px data-URL fits comfortably; above this it's the wrong upload

func (s *Server) handleGetMyProfile(w http.ResponseWriter, r *http.Request) {
	u := mailUserFrom(r.Context())
	fresh, err := s.q.GetUserByID(r.Context(), u.ID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "profile.failed")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"email": fresh.Email, "name": fresh.Name, "job_title": fresh.JobTitle,
		"phone": fresh.Phone, "avatar": fresh.Avatar,
		// The address outside this domain that can be used to get back in. Empty is normal for an
		// employee -- their way back is an administrator. See password_recovery.go.
		"recovery_email": fresh.RecoveryEmail,
	})
}

func (s *Server) handleUpdateMyProfile(w http.ResponseWriter, r *http.Request) {
	u := mailUserFrom(r.Context())
	var req struct {
		Name     string `json:"name"`
		JobTitle string `json:"job_title"`
		Phone    string `json:"phone"`
		Avatar   string `json:"avatar"`
		// Where a reset link may be sent. It has to be OUTSIDE this domain: an address inside it is
		// the mailbox the person is locked out of, which is the circularity this whole flow exists
		// to break.
		RecoveryEmail string `json:"recovery_email"`
	}
	if !decode(w, r, &req) {
		return
	}
	rec := strings.ToLower(strings.TrimSpace(req.RecoveryEmail))
	if rec != "" {
		if !strings.Contains(rec, "@") || strings.HasSuffix(rec, "@"+domainOf(u.Email)) {
			writeErr(w, http.StatusBadRequest, "profile.recovery_email_invalid")
			return
		}
	}
	if err := s.q.SetRecoveryEmail(r.Context(), db.SetRecoveryEmailParams{ID: u.ID, RecoveryEmail: rec}); err != nil {
		writeErr(w, http.StatusInternalServerError, "profile.failed")
		return
	}
	if len(req.Avatar) > maxAvatarBytes {
		writeErr(w, http.StatusBadRequest, "profile.avatar_too_large")
		return
	}
	// Photo: either empty (remove) or an image data-URL — never HTML/an external URL (XSS/tracking).
	if req.Avatar != "" && !strings.HasPrefix(req.Avatar, "data:image/") {
		writeErr(w, http.StatusBadRequest, "profile.avatar_invalid")
		return
	}
	if err := s.q.UpdateMyProfile(r.Context(), db.UpdateMyProfileParams{
		ID: u.ID, Name: strings.TrimSpace(req.Name), JobTitle: strings.TrimSpace(req.JobTitle),
		Phone: strings.TrimSpace(req.Phone), Avatar: req.Avatar,
	}); err != nil {
		writeErr(w, http.StatusInternalServerError, "profile.failed")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "updated"})
}

// handleChangeMyPassword changes the user's own password with STEP-UP (current password required).
// With a mailbox, changes it on Stalwart AND rewrites jmap_cred (otherwise the JMAP proxy would be
// left with the old credential); drops the user's other sessions (the current one stays).
func (s *Server) handleChangeMyPassword(w http.ResponseWriter, r *http.Request) {
	u := mailUserFrom(r.Context())
	var req struct {
		Current string `json:"current"`
		New     string `json:"new"`
	}
	if !decode(w, r, &req) {
		return
	}
	if len(req.New) < minPasswordLen {
		writeErr(w, http.StatusBadRequest, "profile.password_weak")
		return
	}
	fresh, err := s.q.GetUserByID(r.Context(), u.ID)
	if err != nil || !s.verifyUserPassword(r.Context(), fresh, req.Current) {
		writeErr(w, http.StatusForbidden, "auth.invalid_credentials")
		return
	}
	if status, code := s.applyOwnPassword(r.Context(), fresh, req.New, sessionToken(r), "user.password_change_self"); status != 0 {
		writeErr(w, status, code)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "updated"})
}
