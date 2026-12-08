package db

// Chat queries against a real, migrated Postgres. Skipped unless CHAT_TEST_DATABASE_URL names
// one; every row it writes lives under a tenant it creates and deletes.

import (
	"context"
	"encoding/json"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
)

func chatTestDB(t *testing.T) (*Queries, *pgxpool.Pool) {
	t.Helper()
	url := os.Getenv("CHAT_TEST_DATABASE_URL")
	if url == "" {
		t.Skip("CHAT_TEST_DATABASE_URL not set")
	}
	pool, err := pgxpool.New(context.Background(), url)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	t.Cleanup(pool.Close)
	return New(pool), pool
}

func TestChatQueriesIntegration(t *testing.T) {
	q, pool := chatTestDB(t)
	ctx := context.Background()
	var tenant uuid.UUID
	if err := pool.QueryRow(ctx, `INSERT INTO tenants (name) VALUES ('chat-it') RETURNING id`).Scan(&tenant); err != nil {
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
	ana, bo := user("Ana"), user("Bo")

	ch, err := q.CreateChannel(ctx, CreateChannelParams{TenantID: tenant, Kind: "public", Name: "Geral", CreatedBy: ana})
	if err != nil {
		t.Fatalf("channel: %v", err)
	}
	dm, err := q.CreateChannel(ctx, CreateChannelParams{TenantID: tenant, Kind: "dm", DmKey: "k", CreatedBy: ana})
	if err != nil {
		t.Fatalf("dm: %v", err)
	}
	for _, c := range []uuid.UUID{ch.ID, dm.ID} {
		for _, u := range []uuid.UUID{ana, bo} {
			if err := q.AddChannelMember(ctx, AddChannelMemberParams{ChannelID: c, TenantID: tenant, UserID: u, Role: "member"}); err != nil {
				t.Fatalf("member: %v", err)
			}
		}
	}
	// Bo has read nothing yet: put his marker in the past.
	_ = q.SetLastReadAt(ctx, SetLastReadAtParams{ChannelID: ch.ID, UserID: bo, LastReadAt: time.Now().Add(-time.Hour)})

	taken, err := q.ChannelNameTaken(ctx, ChannelNameTakenParams{TenantID: tenant, Name: "geral", ExceptID: uuid.Nil})
	if err != nil || !taken {
		t.Errorf("name taken = %v, %v", taken, err)
	}
	if taken, _ = q.ChannelNameTaken(ctx, ChannelNameTakenParams{TenantID: tenant, Name: "GERAL", ExceptID: ch.ID}); taken {
		t.Error("the channel itself counts as taken")
	}

	// A plain message with a nil forward (NULL), one mentioning Bo, one calling @channel, one forward.
	plain, err := q.CreateMessage(ctx, CreateMessageParams{TenantID: tenant, ChannelID: ch.ID, UserID: ana, Body: "hello deployment"})
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	if plain.ForwardedFrom != nil {
		t.Errorf("nil forward stored as %s", plain.ForwardedFrom)
	}
	direct, _ := q.CreateMessage(ctx, CreateMessageParams{TenantID: tenant, ChannelID: ch.ID, UserID: ana, Body: "ping"})
	if err := q.AddMessageMentions(ctx, AddMessageMentionsParams{MessageID: direct.ID, UserIds: []uuid.UUID{bo, bo}, TenantID: tenant}); err != nil {
		t.Fatalf("mentions: %v", err)
	}
	_, _ = q.CreateMessage(ctx, CreateMessageParams{TenantID: tenant, ChannelID: ch.ID, UserID: ana, Body: "@channel", MentionsAll: true})
	fwd := json.RawMessage(`{"author_name":"Ana","channel_name":"","channel_id":"x","message_id":"y"}`)
	if _, err := q.CreateMessage(ctx, CreateMessageParams{TenantID: tenant, ChannelID: dm.ID, UserID: ana, Body: "fw", ForwardedFrom: fwd}); err != nil {
		t.Fatalf("forward: %v", err)
	}

	rows, err := q.ListChannelsForUser(ctx, ListChannelsForUserParams{UserID: bo, TenantID: tenant})
	if err != nil || len(rows) != 2 {
		t.Fatalf("list: %v %d", err, len(rows))
	}
	for _, r := range rows {
		if r.ID == ch.ID && (r.MentionCount != 2 || r.Unread != 3) {
			t.Errorf("channel counts: unread %d mentions %d", r.Unread, r.MentionCount)
		}
		if _, ok := r.LastMessageAt.(time.Time); !ok {
			t.Errorf("last_message_at = %T", r.LastMessageAt)
		}
	}
	if n, err := q.SetChannelStarred(ctx, SetChannelStarredParams{ChannelID: ch.ID, UserID: bo, Starred: true}); err != nil || n != 1 {
		t.Errorf("star: %d %v", n, err)
	}
	peers, err := q.ListDMPeers(ctx, ListDMPeersParams{TenantID: tenant, UserID: ana})
	if err != nil || len(peers) != 1 || peers[0].UserID != bo {
		t.Errorf("dm peers: %+v %v", peers, err)
	}
	ments, err := q.ListMentionsByMessages(ctx, []uuid.UUID{direct.ID, plain.ID})
	if err != nil || len(ments) != 1 {
		t.Errorf("mentions: %+v %v", ments, err)
	}

	// Prefix search, restricted to a channel, through the sanitised to_tsquery form.
	hits, err := q.SearchMessages(ctx, SearchMessagesParams{UserID: bo, TenantID: tenant, Term: "hello & deploy:*", HasChannel: true, ChannelID: ch.ID, Lim: 10})
	if err != nil || len(hits) != 1 || hits[0].ID != plain.ID || hits[0].ChannelArchived {
		t.Errorf("search: %+v %v", hits, err)
	}

	sm, err := q.CreateScheduledMessage(ctx, CreateScheduledMessageParams{
		TenantID: tenant, ChannelID: ch.ID, UserID: ana, Body: "later", SendAt: time.Now().Add(-time.Minute),
		ParentID: pgtype.UUID{Bytes: plain.ID, Valid: true}, Attachments: json.RawMessage(`[]`), Mentions: []uuid.UUID{bo},
	})
	if err != nil || len(sm.Mentions) != 1 {
		t.Fatalf("schedule: %+v %v", sm, err)
	}
	if n, err := q.PurgeScheduledMessage(ctx, sm.ID); err != nil || n != 1 {
		t.Errorf("claim: %d %v", n, err)
	}
	if n, _ := q.PurgeScheduledMessage(ctx, sm.ID); n != 0 {
		t.Error("second claim succeeded")
	}
	if _, err := q.ListChannelAttachments(ctx, ListChannelAttachmentsParams{ChannelID: ch.ID, TenantID: tenant}); err != nil {
		t.Errorf("attachments: %v", err)
	}
	if _, err := q.ListReactionsByMessages(ctx, []uuid.UUID{plain.ID}); err != nil {
		t.Errorf("reactions: %v", err)
	}
	if _, err := q.ListMessagesByChannel(ctx, ListMessagesByChannelParams{ChannelID: ch.ID, Limit: 5}); err != nil {
		t.Errorf("list messages: %v", err)
	}
	if _, err := q.ListThreadReplies(ctx, pgtype.UUID{Bytes: plain.ID, Valid: true}); err != nil {
		t.Errorf("thread: %v", err)
	}
	if _, err := q.ListScheduledMessages(ctx, ListScheduledMessagesParams{UserID: ana, TenantID: tenant}); err != nil {
		t.Errorf("scheduled list: %v", err)
	}
	if _, err := q.DueScheduledMessages(ctx); err != nil {
		t.Errorf("due scheduled: %v", err)
	}
}
