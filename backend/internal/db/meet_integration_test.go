package db

// Meet queries (removed participants, recording finalization) against a real, migrated Postgres.
// Skipped unless MEET_TEST_DATABASE_URL names one; every row lives under a tenant it creates.

import (
	"context"
	"errors"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
)

type meetFixture struct {
	q       *Queries
	pool    *pgxpool.Pool
	tenant  uuid.UUID
	owner   uuid.UUID
	meeting uuid.UUID
	room    string
}

func meetTestDB(t *testing.T) meetFixture {
	t.Helper()
	url := os.Getenv("MEET_TEST_DATABASE_URL")
	if url == "" {
		t.Skip("MEET_TEST_DATABASE_URL not set")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, url)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	t.Cleanup(pool.Close)
	f := meetFixture{q: New(pool), pool: pool, room: "room-" + uuid.NewString()}
	if err := pool.QueryRow(ctx, `INSERT INTO tenants (name) VALUES ('meet-it') RETURNING id`).Scan(&f.tenant); err != nil {
		t.Fatalf("tenant: %v", err)
	}
	t.Cleanup(func() { _, _ = pool.Exec(context.Background(), `DELETE FROM tenants WHERE id = $1`, f.tenant) })
	if err := pool.QueryRow(ctx, `INSERT INTO mail_users (tenant_id, email, name) VALUES ($1, $2, 'Owner') RETURNING id`,
		f.tenant, "owner-"+uuid.NewString()[:8]+"@example.com").Scan(&f.owner); err != nil {
		t.Fatalf("user: %v", err)
	}
	if err := pool.QueryRow(ctx, `INSERT INTO meetings (tenant_id, owner_user_id, title, room_name)
		VALUES ($1, $2, 'Sync', $3) RETURNING id`, f.tenant, f.owner, f.room).Scan(&f.meeting); err != nil {
		t.Fatalf("meeting: %v", err)
	}
	return f
}

func TestRemovedParticipantLastsUntilRoomClosesIntegration(t *testing.T) {
	f := meetTestDB(t)
	ctx := context.Background()
	guest := "guest-" + uuid.NewString()[:8]
	k, err := f.q.CreateKnock(ctx, CreateKnockParams{MeetingID: f.meeting, TenantID: f.tenant, RoomName: f.room, Name: "G", Identity: guest})
	if err != nil {
		t.Fatalf("knock: %v", err)
	}
	if _, err := f.q.SetKnockStatus(ctx, SetKnockStatusParams{ID: k.ID, Status: "admitted"}); err != nil {
		t.Fatalf("admit: %v", err)
	}
	if err := f.q.AddRemovedParticipant(ctx, AddRemovedParticipantParams{
		MeetingID: f.meeting, TenantID: f.tenant, Identity: guest, RemovedBy: pgtype.UUID{Bytes: f.owner, Valid: true},
	}); err != nil {
		t.Fatalf("remove: %v", err)
	}
	if err := f.q.DenyKnocksForIdentity(ctx, DenyKnocksForIdentityParams{MeetingID: f.meeting, TenantID: f.tenant, Identity: guest}); err != nil {
		t.Fatalf("deny knocks: %v", err)
	}
	if got, _ := f.q.GetKnock(ctx, k.ID); got.Status != "denied" {
		t.Fatalf("knock status = %q, want denied", got.Status)
	}
	if ok, _ := f.q.IsParticipantRemoved(ctx, IsParticipantRemovedParams{MeetingID: f.meeting, Identity: guest}); !ok {
		t.Fatal("removed identity not reported by meeting")
	}
	if ok, _ := f.q.IsRemovedFromRoom(ctx, IsRemovedFromRoomParams{RoomName: f.room, Identity: guest}); !ok {
		t.Fatal("removed identity not reported by room")
	}
	if err := f.q.ClearRemovedParticipantsForRoom(ctx, f.room); err != nil {
		t.Fatalf("clear: %v", err)
	}
	if ok, _ := f.q.IsParticipantRemoved(ctx, IsParticipantRemovedParams{MeetingID: f.meeting, Identity: guest}); ok {
		t.Fatal("removal outlived the room")
	}
}

func TestStoppedTracksRecordingTakesNoNewTracksIntegration(t *testing.T) {
	f := meetTestDB(t)
	ctx := context.Background()
	rec, err := f.q.CreateTracksRecording(ctx, CreateTracksRecordingParams{
		TenantID: f.tenant, RoomName: f.room, MeetingID: pgtype.UUID{Bytes: f.meeting, Valid: true}, StartedBy: "o@example.com",
	})
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	if _, err := f.q.GetLiveRecordingForRoom(ctx, GetLiveRecordingForRoomParams{TenantID: f.tenant, RoomName: f.room}); err != nil {
		t.Fatalf("live recording not found: %v", err)
	}
	if open, _ := f.q.ListOpenTracksRecordingsForRoom(ctx, f.room); len(open) != 1 {
		t.Fatalf("open recordings = %d, want 1", len(open))
	}
	if n, err := f.q.MarkRecordingAssemblyPending(ctx, rec.ID); err != nil || n != 1 {
		t.Fatalf("first stop: n=%d err=%v", n, err)
	}
	if n, _ := f.q.MarkRecordingAssemblyPending(ctx, rec.ID); n != 0 {
		t.Fatalf("second stop requeued the recording (n=%d)", n)
	}
	if _, err := f.q.GetActiveTracksRecordingForRoom(ctx, f.room); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatalf("stopped recording still takes tracks: %v", err)
	}
	if _, err := f.q.GetLiveRecordingForRoom(ctx, GetLiveRecordingForRoomParams{TenantID: f.tenant, RoomName: f.room}); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatalf("stopped recording still blocks a new start: %v", err)
	}
}

func TestRecordingSweepQueriesIntegration(t *testing.T) {
	f := meetTestDB(t)
	ctx := context.Background()
	rec, err := f.q.CreateTracksRecording(ctx, CreateTracksRecordingParams{
		TenantID: f.tenant, RoomName: f.room, MeetingID: pgtype.UUID{Bytes: f.meeting, Valid: true}, StartedBy: "o@example.com",
	})
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	if _, err := f.q.InsertRecordingTrack(ctx, InsertRecordingTrackParams{
		RecordingID: rec.ID, EgressID: "EG_" + uuid.NewString(), TrackID: "TR_1", Participant: "p", Kind: "audio",
	}); err != nil {
		t.Fatalf("track: %v", err)
	}
	// The room closed after the recording started; nothing stopped it.
	if _, err := f.pool.Exec(ctx, `UPDATE meetings SET status = 'ended', actual_end = now() WHERE id = $1`, f.meeting); err != nil {
		t.Fatalf("end meeting: %v", err)
	}
	future := time.Now().Add(time.Hour)
	if _, err := f.q.QueueOrphanTracksRecordings(ctx, QueueOrphanTracksRecordingsParams{
		StartedBefore: time.Now().Add(-12 * time.Hour), EndedBefore: pgtype.Timestamptz{Time: future, Valid: true},
	}); err != nil {
		t.Fatalf("queue orphans: %v", err)
	}
	if _, err := f.q.FailLostRecordingTracks(ctx, pgtype.Timestamptz{Time: future, Valid: true}); err != nil {
		t.Fatalf("fail lost tracks: %v", err)
	}
	var assembly string
	if err := f.pool.QueryRow(ctx, `SELECT assembly_status FROM recordings WHERE id = $1`, rec.ID).Scan(&assembly); err != nil || assembly != "pending" {
		t.Fatalf("assembly_status = %q (%v), want pending", assembly, err)
	}
	if active, _ := f.q.ListActiveRecordingTracks(ctx, rec.ID); len(active) != 0 {
		t.Fatalf("lost track still recording: %d", len(active))
	}
}
