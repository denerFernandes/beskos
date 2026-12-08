package wiki

// Wiki access rules against a real, migrated Postgres. Skipped unless WIKI_TEST_DATABASE_URL names
// one; every row it writes lives under a tenant it creates and deletes.

import (
	"context"
	"os"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/beskosorg/beskos/backend/internal/db"
)

func wikiTestService(t *testing.T) (*Service, uuid.UUID, func(string) uuid.UUID) {
	t.Helper()
	url := os.Getenv("WIKI_TEST_DATABASE_URL")
	if url == "" {
		t.Skip("WIKI_TEST_DATABASE_URL not set")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, url)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	t.Cleanup(pool.Close)
	var tenant uuid.UUID
	if err := pool.QueryRow(ctx, `INSERT INTO tenants (name) VALUES ('wiki-it') RETURNING id`).Scan(&tenant); err != nil {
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
	return New(db.New(pool)), tenant, user
}

func TestWikiAccessIntegration(t *testing.T) {
	svc, tenant, user := wikiTestService(t)
	ctx := context.Background()
	owner, guest := user("Owner"), user("Guest")

	sp, err := svc.CreateSpace(ctx, tenant, owner, SpaceInput{Key: "IT", Name: "IT", Visibility: "restricted"})
	if err != nil {
		t.Fatalf("create space: %v", err)
	}
	if _, err := svc.CreateSpace(ctx, tenant, owner, SpaceInput{Key: "P", Name: "P", Visibility: "public"}); err != ErrInvalid {
		t.Fatalf("creating a public space without a link: want ErrInvalid, got %v", err)
	}
	a, err := svc.CreatePage(ctx, tenant, owner, sp.ID, PageInput{Title: "A", Status: "published"})
	if err != nil {
		t.Fatalf("page a: %v", err)
	}
	b, err := svc.CreatePage(ctx, tenant, owner, sp.ID, PageInput{Title: "B", Status: "published", ParentID: &a.ID})
	if err != nil {
		t.Fatalf("page b: %v", err)
	}

	// Move/create parent validation.
	if err := svc.MovePage(ctx, tenant, owner, a.ID, &b.ID, 0); err != ErrInvalid {
		t.Errorf("move under descendant: want ErrInvalid, got %v", err)
	}
	other, _ := svc.CreateSpace(ctx, tenant, owner, SpaceInput{Key: "O", Name: "O"})
	if _, err := svc.CreatePage(ctx, tenant, owner, other.ID, PageInput{Title: "X", ParentID: &a.ID}); err != ErrInvalid {
		t.Errorf("parent from another space: want ErrInvalid, got %v", err)
	}

	// A person granted only on page B finds the space and sees just that page.
	if _, err := svc.SetPageGrant(ctx, tenant, owner, b.ID, "user", &guest, "viewer"); err != nil {
		t.Fatalf("page grant: %v", err)
	}
	spaces, err := svc.ListSpaces(ctx, tenant, guest)
	if err != nil || len(spaces) != 1 || spaces[0].ID != sp.ID {
		t.Fatalf("page-only grantee spaces: %v %v", spaces, err)
	}
	tree, err := svc.Tree(ctx, tenant, guest, sp.ID)
	if err != nil || len(tree) != 1 || tree[0].ID != b.ID {
		t.Fatalf("page-only grantee tree: %+v %v", tree, err)
	}

	// A grant id is only removable through the page it belongs to.
	g, err := svc.SetPageGrant(ctx, tenant, owner, b.ID, "user", &owner, "editor")
	if err != nil {
		t.Fatalf("grant: %v", err)
	}
	if err := svc.RemovePageGrant(ctx, tenant, owner, a.ID, g.ID); err != ErrNotFound {
		t.Errorf("cross-page grant delete: want ErrNotFound, got %v", err)
	}
	if err := svc.RemovePageGrant(ctx, tenant, owner, b.ID, g.ID); err != nil {
		t.Errorf("own grant delete: %v", err)
	}

	// Turning the public link off restores the visibility from before it was on.
	if _, err := svc.UpdateSpace(ctx, tenant, owner, sp.ID, SpaceInput{Name: "IT", Visibility: "org"}); err != nil {
		t.Fatalf("to org: %v", err)
	}
	pub, err := svc.SetPublicAccess(ctx, tenant, owner, sp.ID, true, false)
	if err != nil || pub.Visibility != "public" || pub.PublicSlug == nil {
		t.Fatalf("enable public: %+v %v", pub, err)
	}
	off, err := svc.SetPublicAccess(ctx, tenant, owner, sp.ID, false, false)
	if err != nil || off.Visibility != "org" || off.PublicSlug != nil {
		t.Fatalf("disable public: want org without slug, got %+v %v", off, err)
	}
}
