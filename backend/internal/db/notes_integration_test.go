package db

// Notes queries against a real, migrated Postgres. Skipped unless NOTES_TEST_DATABASE_URL names
// one; every row it writes lives under a tenant it creates and deletes.

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
)

func notesTestDB(t *testing.T) (*Queries, *pgxpool.Pool, uuid.UUID, func(string) uuid.UUID) {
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
	var tenant uuid.UUID
	if err := pool.QueryRow(ctx, `INSERT INTO tenants (name) VALUES ('notes-it') RETURNING id`).Scan(&tenant); err != nil {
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
	return New(pool), pool, tenant, user
}

func TestUpdateNoteIfCurrentIntegration(t *testing.T) {
	q, _, tenant, user := notesTestDB(t)
	ctx := context.Background()
	ana := user("Ana")
	n, err := q.CreateNote(ctx, CreateNoteParams{TenantID: tenant, OwnerUserID: ana, Title: "t", BodyJson: json.RawMessage("[]")})
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	by := pgtype.UUID{Bytes: ana, Valid: true}
	first, err := q.UpdateNoteIfCurrent(ctx, UpdateNoteIfCurrentParams{
		NoteID: n.ID, TenantID: tenant, ExpectedUpdatedAt: n.UpdatedAt, Title: "one", BodyJson: json.RawMessage("[]"), UpdatedBy: by,
	})
	if err != nil {
		t.Fatalf("first save: %v", err)
	}
	// A second editor still holding the original copy is refused.
	_, err = q.UpdateNoteIfCurrent(ctx, UpdateNoteIfCurrentParams{
		NoteID: n.ID, TenantID: tenant, ExpectedUpdatedAt: n.UpdatedAt, Title: "stale", BodyJson: json.RawMessage("[]"), UpdatedBy: by,
	})
	if !errors.Is(err, pgx.ErrNoRows) {
		t.Fatalf("stale save: want ErrNoRows, got %v", err)
	}
	// The JSON round trip of updated_at keeps the precision the comparison needs.
	raw, _ := json.Marshal(first)
	var back Note
	if err := json.Unmarshal(raw, &back); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if _, err := q.UpdateNoteIfCurrent(ctx, UpdateNoteIfCurrentParams{
		NoteID: n.ID, TenantID: tenant, ExpectedUpdatedAt: back.UpdatedAt, Title: "two", BodyJson: json.RawMessage("[]"), UpdatedBy: by,
	}); err != nil {
		t.Fatalf("save after round trip: %v", err)
	}
}

func TestMeetingNoteRevocationIntegration(t *testing.T) {
	q, pool, tenant, user := notesTestDB(t)
	ctx := context.Background()
	owner, bo := user("Owner"), user("Bo")
	var meeting uuid.UUID
	if err := pool.QueryRow(ctx, `INSERT INTO meetings (tenant_id, owner_user_id, title, room_name)
		VALUES ($1, $2, 'Sync', $3) RETURNING id`, tenant, owner, "room-"+uuid.NewString()).Scan(&meeting); err != nil {
		t.Fatalf("meeting: %v", err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO meeting_participants (meeting_id, tenant_id, email, user_id, role)
		VALUES ($1, $2, 'bo@example.com', $3, 'guest')`, meeting, tenant, bo); err != nil {
		t.Fatalf("participant: %v", err)
	}
	note, err := q.GetOrCreateMeetingNote(ctx, GetOrCreateMeetingNoteParams{MeetingID: meeting, TenantID: tenant})
	if err != nil {
		t.Fatalf("note: %v", err)
	}
	sync := func() {
		if err := q.SyncMeetingNoteGrants(ctx, SyncMeetingNoteGrantsParams{NoteID: note.ID, TenantID: tenant}); err != nil {
			t.Fatalf("sync: %v", err)
		}
	}
	role := func() int32 {
		r, err := q.NoteRole(ctx, NoteRoleParams{UserID: bo, NoteID: note.ID, TenantID: tenant})
		if err != nil {
			t.Fatalf("role: %v", err)
		}
		return r
	}
	sync()
	if role() != 3 {
		t.Fatalf("participant should be editor, got %d", role())
	}
	recipients, err := q.ListMeetingNoteRecipients(ctx, ListMeetingNoteRecipientsParams{NoteID: note.ID, TenantID: tenant})
	if err != nil || len(recipients) != 2 {
		t.Fatalf("recipients = %v, %v", recipients, err)
	}

	grants, _ := q.ListNoteGrants(ctx, ListNoteGrantsParams{NoteID: note.ID, TenantID: tenant})
	if len(grants) != 1 {
		t.Fatalf("grants = %d", len(grants))
	}
	// A grant id paired with another note's id deletes nothing.
	if n, err := q.DeleteNoteGrant(ctx, DeleteNoteGrantParams{ID: grants[0].ID, NoteID: uuid.New(), TenantID: tenant}); err != nil || n != 0 {
		t.Fatalf("cross-note delete = %d, %v", n, err)
	}
	if n, err := q.DeleteNoteGrant(ctx, DeleteNoteGrantParams{ID: grants[0].ID, NoteID: note.ID, TenantID: tenant}); err != nil || n != 1 {
		t.Fatalf("delete = %d, %v", n, err)
	}
	sync()
	if role() != 0 {
		t.Fatalf("a removed participant was added back with rank %d", role())
	}
	// Sharing by hand lifts the revocation.
	if _, err := q.UpsertNoteGrant(ctx, UpsertNoteGrantParams{TenantID: tenant, NoteID: note.ID, SubjectType: "user",
		SubjectID: pgtype.UUID{Bytes: bo, Valid: true}, Role: "viewer"}); err != nil {
		t.Fatalf("share: %v", err)
	}
	if err := q.ClearNoteGrantRevocation(ctx, ClearNoteGrantRevocationParams{NoteID: note.ID, UserID: bo, TenantID: tenant}); err != nil {
		t.Fatalf("clear: %v", err)
	}
	sync()
	if role() != 1 {
		t.Fatalf("manual viewer grant should stand, got %d", role())
	}
	row, err := q.GetNote(ctx, GetNoteParams{UserID: bo, NoteID: note.ID, TenantID: tenant})
	if err != nil || row.RoleRank != 1 {
		t.Fatalf("GetNote role_rank = %d, %v", row.RoleRank, err)
	}
}
