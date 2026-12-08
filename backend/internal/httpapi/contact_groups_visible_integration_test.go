package httpapi

// Visibility of contact groups against a real, migrated Postgres. Skipped unless
// CONTACTS_TEST_DATABASE_URL names one; every row it writes lives under a tenant it creates and
// deletes.

import (
	"context"
	"encoding/json"
	"os"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/beskosorg/beskos/backend/internal/db"
)

func TestSharedContactGroupIsVisibleToRecipientOnly(t *testing.T) {
	url := os.Getenv("CONTACTS_TEST_DATABASE_URL")
	if url == "" {
		t.Skip("CONTACTS_TEST_DATABASE_URL not set")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, url)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	t.Cleanup(pool.Close)
	var tenant uuid.UUID
	if err := pool.QueryRow(ctx, `INSERT INTO tenants (name) VALUES ('contacts-groups-it') RETURNING id`).Scan(&tenant); err != nil {
		t.Fatalf("tenant: %v", err)
	}
	t.Cleanup(func() { _, _ = pool.Exec(context.Background(), `DELETE FROM tenants WHERE id = $1`, tenant) })
	user := func(name string) uuid.UUID {
		var id uuid.UUID
		if err := pool.QueryRow(ctx, `INSERT INTO mail_users (tenant_id, email, name) VALUES ($1, $2, $3) RETURNING id`,
			tenant, name+"-"+uuid.NewString()[:8]+"@example.com", name).Scan(&id); err != nil {
			t.Fatalf("user: %v", err)
		}
		return id
	}
	owner, reader, other := user("Owner"), user("Reader"), user("Other")
	q := db.New(pool)
	g, err := q.CreateContactGroup(ctx, db.CreateContactGroupParams{TenantID: tenant, OwnerUserID: owner, Name: "Clients", Color: "#000"})
	if err != nil {
		t.Fatalf("group: %v", err)
	}
	c, err := q.CreateContact(ctx, db.CreateContactParams{
		TenantID: tenant, OwnerUserID: owner, Kind: "person", Name: "Client", Tags: []string{},
		ExtraEmails: []string{}, ExtraPhones: []string{}, CustomFields: json.RawMessage("{}"),
	})
	if err != nil {
		t.Fatalf("contact: %v", err)
	}
	if err := q.AddContactToOwnGroup(ctx, db.AddContactToOwnGroupParams{ContactID: c.ID, GroupID: g.ID, OwnerUserID: owner, TenantID: tenant}); err != nil {
		t.Fatalf("member: %v", err)
	}
	if err := q.SetGroupUserShare(ctx, db.SetGroupUserShareParams{GroupID: g.ID, UserID: reader}); err != nil {
		t.Fatalf("share: %v", err)
	}

	groups, err := q.ListVisibleContactGroups(ctx, db.ListVisibleContactGroupsParams{UserID: reader, TenantID: tenant})
	if err != nil || len(groups) != 1 || groups[0].ID != g.ID || !groups[0].Shared || groups[0].OwnerName != "Owner" {
		t.Fatalf("reader groups = %+v, %v", groups, err)
	}
	mems, err := q.ListVisibleContactMemberships(ctx, db.ListVisibleContactMembershipsParams{UserID: reader, TenantID: tenant})
	if err != nil || len(mems) != 1 || mems[0].ContactID != c.ID {
		t.Fatalf("reader memberships = %+v, %v", mems, err)
	}
	if own, _ := q.ListVisibleContactGroups(ctx, db.ListVisibleContactGroupsParams{UserID: owner, TenantID: tenant}); len(own) != 1 || own[0].Shared {
		t.Fatalf("owner groups = %+v", own)
	}
	if none, _ := q.ListVisibleContactGroups(ctx, db.ListVisibleContactGroupsParams{UserID: other, TenantID: tenant}); len(none) != 0 {
		t.Fatalf("other user sees %+v", none)
	}
}
