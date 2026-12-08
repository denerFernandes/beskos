package httpapi

// The note save path against a real, migrated Postgres. Skipped unless NOTES_TEST_DATABASE_URL
// names one; every row it writes lives under a tenant it creates and deletes.

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/beskosorg/beskos/backend/internal/assistant"
	"github.com/beskosorg/beskos/backend/internal/db"
)

func notesSaveTestServer(t *testing.T) (*Server, uuid.UUID, uuid.UUID) {
	t.Helper()
	url := os.Getenv("NOTES_TEST_DATABASE_URL")
	if url == "" {
		t.Skip("NOTES_TEST_DATABASE_URL not set")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, url)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	t.Cleanup(pool.Close)
	var tenant, user uuid.UUID
	if err := pool.QueryRow(ctx, `INSERT INTO tenants (name) VALUES ('notes-save-it') RETURNING id`).Scan(&tenant); err != nil {
		t.Fatalf("tenant: %v", err)
	}
	t.Cleanup(func() { _, _ = pool.Exec(context.Background(), `DELETE FROM tenants WHERE id = $1`, tenant) })
	if err := pool.QueryRow(ctx, `INSERT INTO mail_users (tenant_id, email, name) VALUES ($1, $2, 'Ana') RETURNING id`,
		tenant, "ana-"+uuid.NewString()[:8]+"@example.com").Scan(&user); err != nil {
		t.Fatalf("user: %v", err)
	}
	return &Server{q: db.New(pool)}, tenant, user
}

func TestSaveNoteIfCurrentRefusesStaleCopy(t *testing.T) {
	s, tenant, user := notesSaveTestServer(t)
	ctx := context.Background()
	n, err := s.q.CreateNote(ctx, db.CreateNoteParams{TenantID: tenant, OwnerUserID: user, Title: "t", BodyJson: json.RawMessage("[]")})
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	in := noteSave{NoteID: n.ID, TenantID: tenant, UserID: user, Expected: n.UpdatedAt, Title: " one ", Body: assistantBlocks("hello")}
	saved, err := s.saveNoteIfCurrent(ctx, in)
	if err != nil {
		t.Fatalf("save: %v", err)
	}
	if saved.Title != "one" || saved.BodyText == "" {
		t.Fatalf("saved = %q / %q", saved.Title, saved.BodyText)
	}
	if _, err := s.saveNoteIfCurrent(ctx, in); !errors.Is(err, errNoteConflict) {
		t.Fatalf("stale save: want errNoteConflict, got %v", err)
	}
}

func TestAssistantNoteEditKeepsTitleAndBumpsVersion(t *testing.T) {
	s, tenant, user := notesSaveTestServer(t)
	ctx := context.Background()
	n, err := s.q.CreateNote(ctx, db.CreateNoteParams{TenantID: tenant, OwnerUserID: user, Title: "Plan", BodyJson: json.RawMessage("[]")})
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	id := assistant.Identity{UserID: user, TenantID: tenant}
	out, err := s.assistantNotesEdit(ctx, id, assistant.NoteEdit{NoteID: n.ID.String(), Content: "new body"})
	if err != nil {
		t.Fatalf("edit: %v", err)
	}
	if out.Title != "Plan" || !strings.Contains(out.Text, "new body") {
		t.Fatalf("edit result = %+v", out)
	}
	cur, err := s.q.GetNote(ctx, db.GetNoteParams{UserID: user, NoteID: n.ID, TenantID: tenant})
	if err != nil {
		t.Fatalf("get: %v", err)
	}
	if !cur.UpdatedAt.After(n.UpdatedAt) {
		t.Fatalf("updated_at did not move: %v -> %v", n.UpdatedAt, cur.UpdatedAt)
	}
}

func TestListNotesOmitsBody(t *testing.T) {
	s, tenant, user := notesSaveTestServer(t)
	ctx := context.Background()
	body := assistantBlocks(strings.Repeat("x", 400))
	if _, err := s.q.CreateNote(ctx, db.CreateNoteParams{
		TenantID: tenant, OwnerUserID: user, Title: "t", BodyJson: body, BodyText: noteText(body),
	}); err != nil {
		t.Fatalf("create: %v", err)
	}
	r := httptest.NewRequest(http.MethodGet, "/notes", nil)
	r = r.WithContext(withMailUser(r.Context(), db.MailUser{ID: user, TenantID: tenant}))
	w := httptest.NewRecorder()
	s.handleListNotes(w, r)
	var got struct {
		Notes []map[string]any `json:"notes"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil || len(got.Notes) != 1 {
		t.Fatalf("list: %v %s", err, w.Body.String())
	}
	if _, ok := got.Notes[0]["body_json"]; ok {
		t.Fatal("list returned body_json")
	}
	if p, _ := got.Notes[0]["preview"].(string); len(p) == 0 || len(p) > 160 {
		t.Fatalf("preview length = %d", len(p))
	}
}
