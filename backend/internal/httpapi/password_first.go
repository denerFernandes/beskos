package httpapi

// The password a person must choose on first access. An account an administrator created, or a
// password an administrator reset for someone else, carries mail_users.must_change_password; until
// the person sets their own, the session reaches only what the change screen needs.

import (
	"context"
	"encoding/base64"
	"errors"
	"log"
	"net/http"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/beskosorg/beskos/backend/internal/auth"
	"github.com/beskosorg/beskos/backend/internal/db"
	"github.com/beskosorg/beskos/backend/internal/stalwart"
)

// minPasswordLen is the self-service minimum; Stalwart applies its own strength check on top.
const minPasswordLen = 10

// passwordChangeAllowed lists what a session may reach while the password is still the one an
// administrator chose: the change screen itself and what the app needs to draw it.
var passwordChangeAllowed = map[string]bool{
	"GET /api/me":                 true,
	"GET /api/settings":           true,
	"GET /api/branding":           true,
	"POST /api/me/password/first": true,
	"POST /api/auth/logout":       true,
	"POST /api/webmail/logout":    true,
}

// requirePasswordChosen refuses every authenticated route outside passwordChangeAllowed while the
// person still has to choose their own password. Mounted after requireWebmailSession.
func (s *Server) requirePasswordChosen(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if mailUserFrom(r.Context()).MustChangePassword && !passwordChangeAllowed[r.Method+" "+r.URL.Path] {
			writeErr(w, http.StatusForbidden, "auth.password_change_required")
			return
		}
		next.ServeHTTP(w, r)
	})
}

// setMustChangePassword records whether the person still has to choose their own password. A
// failure is logged and not returned: the password itself has already changed by then.
func (s *Server) setMustChangePassword(ctx context.Context, id, tenantID uuid.UUID, must bool) {
	if err := s.q.SetMustChangePassword(ctx, db.SetMustChangePasswordParams{
		ID: id, TenantID: tenantID, MustChangePassword: must,
	}); err != nil {
		log.Printf("password: could not set must_change_password=%v for %s: %v", must, id, err)
	}
}

// applyOwnPassword sets a password the person chose themselves, after the caller has verified
// them: Stalwart (when there is a mailbox), the brokered JMAP credential, the panel hash, the
// person's other sessions (dropped; keepToken stays), the first-access flag (cleared), and the
// audit entry. Returns 0 on success, otherwise the status and error code to answer with.
func (s *Server) applyOwnPassword(ctx context.Context, u db.MailUser, newPw, keepToken, action string) (int, string) {
	if u.StalwartAccountID != nil {
		if err := s.sw.SetAccountPassword(ctx, *u.StalwartAccountID, newPw); err != nil {
			log.Printf("profile: Stalwart refused: %v", err)
			if errors.Is(err, stalwart.ErrWeakPassword) {
				return http.StatusBadRequest, "mailbox.password_weak"
			}
			return http.StatusBadGateway, "mailbox.stalwart_failed"
		}
		// JMAP credential follows the new password (brokering H11).
		basic := base64.StdEncoding.EncodeToString([]byte(u.Email + ":" + newPw))
		_ = s.q.SetJmapCred(ctx, db.SetJmapCredParams{ID: u.ID, JmapCred: s.encTOTP(basic)})
	}
	if hash, herr := auth.HashPassword(newPw); herr == nil {
		_ = s.q.UpdateUserPassword(ctx, db.UpdateUserPasswordParams{ID: u.ID, PasswordHash: hash})
	}
	_ = s.q.DeleteUserWebmailSessionsExcept(ctx, db.DeleteUserWebmailSessionsExceptParams{
		MailUserID: u.ID, KeepToken: keepToken,
	})
	if u.MustChangePassword {
		s.setMustChangePassword(ctx, u.ID, u.TenantID, false)
	}
	_ = s.q.InsertAudit(ctx, db.InsertAuditParams{
		TenantID: pgtype.UUID{Bytes: u.TenantID, Valid: true}, Actor: u.Email,
		Action: action, Target: "",
	})
	return 0, ""
}

// handleFirstPassword is the forced first-access change. It asks for the temporary password the
// person signed in with, so a session taken over by somebody else cannot choose the new one. It
// only works while the flag is set.
func (s *Server) handleFirstPassword(w http.ResponseWriter, r *http.Request) {
	u := mailUserFrom(r.Context())
	var req struct {
		Current string `json:"current"`
		New     string `json:"new"`
	}
	if !decode(w, r, &req) {
		return
	}
	fresh, err := s.q.GetUserByID(r.Context(), u.ID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "profile.failed")
		return
	}
	if !fresh.MustChangePassword {
		writeErr(w, http.StatusForbidden, "profile.password_change_not_required")
		return
	}
	if len(req.New) < minPasswordLen {
		writeErr(w, http.StatusBadRequest, "profile.password_weak")
		return
	}
	if !s.verifyUserPassword(r.Context(), fresh, req.Current) {
		writeErr(w, http.StatusForbidden, "auth.invalid_credentials")
		return
	}
	// The temporary password is known to the administrator who chose it; keeping it defeats the step.
	if req.New == req.Current {
		writeErr(w, http.StatusBadRequest, "profile.password_same")
		return
	}
	if status, code := s.applyOwnPassword(r.Context(), fresh, req.New, sessionToken(r), "user.password_change_first"); status != 0 {
		writeErr(w, status, code)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "updated"})
}
