package httpapi

import (
	"context"
	"fmt"
	"log"

	"github.com/google/uuid"

	"github.com/beskosorg/beskos/backend/internal/db"
	"github.com/beskosorg/beskos/backend/internal/mailbox"
)

// removeFailure says which side refused a removal; either way the alias still exists in our table.
type removeFailure struct {
	stage string // "mailserver" or "database"
	err   error
}

func (f removeFailure) Error() string { return f.stage + ": " + f.err.Error() }
func (f removeFailure) Unwrap() error { return f.err }

// removeAlias takes an alias away from its owner. The mail server goes first (the account's alias
// list rewritten without it), the row second: if the mail server refuses, the row stays and the
// request can simply be retried; if the row cannot be deleted, the mail server is put back. The
// address is never free in our table while the mail server still delivers it.
func (s *Server) removeAlias(ctx context.Context, tenant uuid.UUID, alias db.EmailAlias, owner db.MailUser) error {
	if err := s.syncAliasesExcept(ctx, tenant, owner, &alias); err != nil {
		return removeFailure{"mailserver", err}
	}
	if err := s.q.DeleteEmailAlias(ctx, db.DeleteEmailAliasParams{ID: alias.ID, TenantID: tenant}); err != nil {
		if rerr := s.syncAliasesToStalwart(ctx, tenant, owner); rerr != nil {
			log.Printf("alias %s of %s: could not restore the mail server list: %v", alias.Address, owner.Email, rerr)
		}
		return removeFailure{"database", err}
	}
	s.dropSenderIdentity(ctx, owner, alias.Address)
	return nil
}

// dropSenderIdentity destroys the person's JMAP Identity for an address they no longer own, so it
// stops being offered as a sender. Best effort and idempotent: no stored credential or no such
// identity is fine, and a failure is logged (address and account only) without failing the removal.
func (s *Server) dropSenderIdentity(ctx context.Context, owner db.MailUser, address string) {
	if s.sw == nil {
		return
	}
	cred, ok := s.decryptCred(owner.JmapCred)
	if !ok {
		return
	}
	if err := mailbox.NewUserClient(s.sw.BaseURL(), cred).DestroyIdentity(ctx, address); err != nil {
		log.Printf("alias %s: could not destroy the sender identity of %s: %v", address, owner.Email, err)
	}
}

// releaseFromOwner is removeAlias for a row looked up by address, used when a mailbox is restored.
func (s *Server) releaseFromOwner(ctx context.Context, tenant uuid.UUID, alias db.EmailAlias) error {
	owner, err := s.q.GetMailUserInTenant(ctx, db.GetMailUserInTenantParams{ID: alias.MailUserID, TenantID: tenant})
	if err != nil {
		// No owner to resync: only the row is left to remove.
		if derr := s.q.DeleteEmailAlias(ctx, db.DeleteEmailAliasParams{ID: alias.ID, TenantID: tenant}); derr != nil {
			return fmt.Errorf("take the address back from the successor: %w", derr)
		}
		return nil
	}
	if err := s.removeAlias(ctx, tenant, alias, owner); err != nil {
		return fmt.Errorf("take the address back from the successor: %w", err)
	}
	return nil
}
