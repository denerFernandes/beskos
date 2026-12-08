package db

// Contact merge and group-membership queries against a real, migrated Postgres. Skipped unless
// CONTACTS_TEST_DATABASE_URL names one; every row it writes lives under a tenant it creates and
// deletes.

import (
	"context"
	"encoding/json"
	"os"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
)

type contactsFixture struct {
	q      *Queries
	pool   *pgxpool.Pool
	tenant uuid.UUID
}

func newContactsFixture(t *testing.T) contactsFixture {
	t.Helper()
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
	if err := pool.QueryRow(ctx, `INSERT INTO tenants (name) VALUES ('contacts-it') RETURNING id`).Scan(&tenant); err != nil {
		t.Fatalf("tenant: %v", err)
	}
	t.Cleanup(func() { _, _ = pool.Exec(context.Background(), `DELETE FROM tenants WHERE id = $1`, tenant) })
	return contactsFixture{q: New(pool), pool: pool, tenant: tenant}
}

func (f contactsFixture) user(t *testing.T, name string) uuid.UUID {
	t.Helper()
	var id uuid.UUID
	if err := f.pool.QueryRow(context.Background(),
		`INSERT INTO mail_users (tenant_id, email, name) VALUES ($1, $2, $3) RETURNING id`,
		f.tenant, name+"-"+uuid.NewString()[:8]+"@example.com", name).Scan(&id); err != nil {
		t.Fatalf("user: %v", err)
	}
	return id
}

func (f contactsFixture) contact(t *testing.T, owner uuid.UUID, kind, name, email string) Contact {
	t.Helper()
	c, err := f.q.CreateContact(context.Background(), CreateContactParams{
		TenantID: f.tenant, OwnerUserID: owner, Kind: kind, Name: name, Email: email,
		Tags: []string{}, ExtraEmails: []string{}, ExtraPhones: []string{}, CustomFields: json.RawMessage("{}"),
	})
	if err != nil {
		t.Fatalf("contact: %v", err)
	}
	return c
}

func (f contactsFixture) group(t *testing.T, owner uuid.UUID) uuid.UUID {
	t.Helper()
	g, err := f.q.CreateContactGroup(context.Background(), CreateContactGroupParams{
		TenantID: f.tenant, OwnerUserID: owner, Name: "G", Color: "#000000",
	})
	if err != nil {
		t.Fatalf("group: %v", err)
	}
	return g.ID
}

func TestAddContactToOwnGroupRejectsForeignGroup(t *testing.T) {
	f := newContactsFixture(t)
	ctx := context.Background()
	ana, bo := f.user(t, "Ana"), f.user(t, "Bo")
	c := f.contact(t, ana, "person", "Card", "card@example.com")
	own, foreign := f.group(t, ana), f.group(t, bo)
	for _, g := range []uuid.UUID{own, foreign} {
		if err := f.q.AddContactToOwnGroup(ctx, AddContactToOwnGroupParams{
			ContactID: c.ID, GroupID: g, OwnerUserID: ana, TenantID: f.tenant,
		}); err != nil {
			t.Fatalf("add: %v", err)
		}
	}
	got, err := f.q.ListContactGroupsOf(ctx, c.ID)
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if len(got) != 1 || got[0] != own {
		t.Fatalf("memberships = %v, want only %v", got, own)
	}
}

func TestMergeContactIntoMovesEverything(t *testing.T) {
	f := newContactsFixture(t)
	ctx := context.Background()
	ana, bo := f.user(t, "Ana"), f.user(t, "Bo")
	keep := f.contact(t, ana, "company", "Acme", "a@acme.com")
	dup := f.contact(t, ana, "company", "Acme Inc", "b@acme.com")
	person := f.contact(t, bo, "person", "Pat", "pat@acme.com")
	if _, err := f.pool.Exec(ctx, `UPDATE contacts SET company_id = $1 WHERE id = $2`, dup.ID, person.ID); err != nil {
		t.Fatalf("link person: %v", err)
	}
	g := f.group(t, ana)
	if err := f.q.AddContactToOwnGroup(ctx, AddContactToOwnGroupParams{ContactID: dup.ID, GroupID: g, OwnerUserID: ana, TenantID: f.tenant}); err != nil {
		t.Fatalf("group member: %v", err)
	}
	if _, err := f.pool.Exec(ctx, `INSERT INTO crm_notes (tenant_id, author_id, body, contact_id) VALUES ($1, $2, 'n', $3)`, f.tenant, bo, dup.ID); err != nil {
		t.Fatalf("note: %v", err)
	}
	var board, col, card uuid.UUID
	if err := f.pool.QueryRow(ctx, `INSERT INTO boards (tenant_id, name) VALUES ($1, 'B') RETURNING id`, f.tenant).Scan(&board); err != nil {
		t.Fatalf("board: %v", err)
	}
	if err := f.pool.QueryRow(ctx, `INSERT INTO board_columns (board_id, tenant_id, name) VALUES ($1, $2, 'C') RETURNING id`, board, f.tenant).Scan(&col); err != nil {
		t.Fatalf("column: %v", err)
	}
	if err := f.pool.QueryRow(ctx, `INSERT INTO cards (tenant_id, board_id, column_id, title, number, contact_id) VALUES ($1, $2, $3, 'T', 1, $4) RETURNING id`,
		f.tenant, board, col, dup.ID).Scan(&card); err != nil {
		t.Fatalf("card: %v", err)
	}

	base := MergeContactIntoParams{
		Email: "a@acme.com", Tags: []string{}, ExtraEmails: []string{"b@acme.com"}, ExtraPhones: []string{},
		CustomFields: json.RawMessage("{}"), KeepID: keep.ID, MergeID: dup.ID, TenantID: f.tenant,
	}
	// Not the owner: nothing changes.
	wrong := base
	wrong.OwnerUserID = bo
	if n, err := f.q.MergeContactInto(ctx, wrong); err != nil || n != 0 {
		t.Fatalf("foreign merge = %d, %v; want 0", n, err)
	}
	ok := base
	ok.OwnerUserID = ana
	if n, err := f.q.MergeContactInto(ctx, ok); err != nil || n != 1 {
		t.Fatalf("merge = %d, %v; want 1", n, err)
	}

	var extra []string
	if err := f.pool.QueryRow(ctx, `SELECT extra_emails FROM contacts WHERE id = $1`, keep.ID).Scan(&extra); err != nil {
		t.Fatalf("keep: %v", err)
	}
	if len(extra) != 1 || extra[0] != "b@acme.com" {
		t.Fatalf("extra_emails = %v", extra)
	}
	var gone bool
	_ = f.pool.QueryRow(ctx, `SELECT NOT EXISTS (SELECT 1 FROM contacts WHERE id = $1)`, dup.ID).Scan(&gone)
	if !gone {
		t.Fatal("duplicate still exists")
	}
	var notes, cards, members int
	var company pgtype.UUID
	_ = f.pool.QueryRow(ctx, `SELECT count(*) FROM crm_notes WHERE contact_id = $1`, keep.ID).Scan(&notes)
	_ = f.pool.QueryRow(ctx, `SELECT count(*) FROM cards WHERE contact_id = $1`, keep.ID).Scan(&cards)
	_ = f.pool.QueryRow(ctx, `SELECT count(*) FROM contact_group_members WHERE contact_id = $1 AND group_id = $2`, keep.ID, g).Scan(&members)
	_ = f.pool.QueryRow(ctx, `SELECT company_id FROM contacts WHERE id = $1`, person.ID).Scan(&company)
	if notes != 1 || cards != 1 || members != 1 {
		t.Fatalf("moved notes=%d cards=%d groups=%d, want 1 each", notes, cards, members)
	}
	if !company.Valid || uuid.UUID(company.Bytes) != keep.ID {
		t.Fatalf("person company = %v, want %v", company, keep.ID)
	}
}

func TestMergeContactIntoRejectsKindMismatch(t *testing.T) {
	f := newContactsFixture(t)
	ctx := context.Background()
	ana := f.user(t, "Ana")
	keep := f.contact(t, ana, "person", "Pat", "p@example.com")
	dup := f.contact(t, ana, "company", "Acme", "")
	n, err := f.q.MergeContactInto(ctx, MergeContactIntoParams{
		Tags: []string{}, ExtraEmails: []string{}, ExtraPhones: []string{}, CustomFields: json.RawMessage("{}"),
		KeepID: keep.ID, MergeID: dup.ID, OwnerUserID: ana, TenantID: f.tenant,
	})
	if err != nil || n != 0 {
		t.Fatalf("merge = %d, %v; want 0", n, err)
	}
}
