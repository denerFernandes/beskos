package httpapi

import (
	"context"
	"fmt"
	"log"
	"regexp"
	"strings"

	"github.com/beskosorg/beskos/backend/internal/db"
)

// loginPattern is the local part a new mailbox may take: lowercase letters, digits and . _ -,
// starting and ending with a letter or digit, at most 64 characters.
var loginPattern = regexp.MustCompile(`^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$`)

// normalizeLogin trims and lowercases the requested local part and reports whether it is valid.
// The same string becomes both the Stalwart account name and the panel e-mail, so they match.
func normalizeLogin(raw string) (string, bool) {
	login := strings.ToLower(strings.TrimSpace(raw))
	if !loginPattern.MatchString(login) || strings.Contains(login, "..") {
		return "", false
	}
	return login, true
}

// dropOrphanAccount destroys a Stalwart account created moments ago whose panel record could not
// be written. Without it the mailbox would keep receiving mail under a password the administrator
// chose, with no row in the panel to reset, suspend or delete it.
func (s *Server) dropOrphanAccount(ctx context.Context, acctID string) {
	if err := s.sw.DeleteAccount(ctx, acctID); err != nil {
		log.Printf("users: ORPHAN Stalwart account %s left behind, delete it by hand: %v", acctID, err)
	}
}

// endSessionsAfterReset ends every way into the target account that predates an administrator's
// password reset: all webmail sessions and every device token. When the actor resets their own
// password, the current session (keepToken) stays and their device tokens are left alone, as in a
// self-service change.
func (s *Server) endSessionsAfterReset(ctx context.Context, target, actor db.MailUser, keepToken string) error {
	if target.ID == actor.ID {
		if err := s.q.DeleteUserWebmailSessionsExcept(ctx, db.DeleteUserWebmailSessionsExceptParams{
			MailUserID: target.ID, KeepToken: keepToken,
		}); err != nil {
			log.Printf("users: ending other sessions of %s after a password reset failed: %v", target.ID, err)
			return fmt.Errorf("delete sessions: %w", err)
		}
		return nil
	}
	if err := s.q.DeleteWebmailSessionsForUser(ctx, target.ID); err != nil {
		log.Printf("users: ending sessions of %s after a password reset failed: %v", target.ID, err)
		return fmt.Errorf("delete sessions: %w", err)
	}
	if err := s.q.RevokeDeviceTokensForUser(ctx, db.RevokeDeviceTokensForUserParams{
		MailUserID: target.ID, TenantID: target.TenantID,
	}); err != nil {
		log.Printf("users: revoking device tokens of %s after a password reset failed: %v", target.ID, err)
		return fmt.Errorf("revoke device tokens: %w", err)
	}
	return nil
}
