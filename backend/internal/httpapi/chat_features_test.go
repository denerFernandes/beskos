package httpapi

// Chat features: search query building, channel name uniqueness, stars, forward rules, the
// scheduled send's shared path and the chat call room's membership check. Same fake database as
// chat_security_test.go.

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/beskosorg/beskos/backend/internal/db"
)

func TestChatTSQuery(t *testing.T) {
	sixteen := strings.TrimSuffix(strings.Repeat("w & ", chatSearchMaxWords), " & ") + ":*"
	for in, want := range map[string]string{
		"":                       "",
		"a":                      "",
		"de":                     "de:*",
		"deploy rel":             "deploy & rel:*",
		"  Deploy   rel  ":       "Deploy & rel:*",
		"a & b | !c":             "a & b & c:*",
		"it's (broken):*":        "it & s & broken:*",
		`back\slash<->x`:         "back & slash & x:*",
		"v1.2-rc":                "v1 & 2 & rc:*",
		"'; DROP TABLE x; --":    "DROP & TABLE & x:*",
		"!!! ::: ***":            "",
		"caf\u00e9 r\u00e9":      "caf\u00e9 & r\u00e9:*", // letters outside ASCII are words
		"\u65e5\u672c":           "\u65e5\u672c:*",
		"e\u0301cole":            "e\u0301cole:*", // a combining accent stays in its word
		strings.Repeat("w ", 40): sixteen,         // capped word count
	} {
		if got := chatTSQuery(in); got != want {
			t.Errorf("chatTSQuery(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestSearchFiltersAndChannelScope(t *testing.T) {
	me := person("member", false)
	ch := uuid.New()
	srv, f := newChatServer(t, map[string]any{"GetMembership": membership(ch, me, "member")}, nil)
	w := call(srv.handleSearchChannelMessages, me, ``, map[string]string{"id": ch.String()})
	checkCode(t, "empty query", w, 200, "")

	p := srv.parseChatSearch(context.Background(), me, "deploy before:2026-01-02 after:bad fa")
	if p.Term != "deploy & fa:*" || !p.HasBefore || p.HasAfter {
		t.Errorf("parse = %+v", p)
	}
	if f.ran("SearchMessages") {
		t.Error("empty query: searched anyway")
	}
	srv, _ = newChatServer(t, nil, nil)
	checkCode(t, "outsider", call(srv.handleSearchChannelMessages, me, ``, map[string]string{"id": ch.String()}), 403, "chat.not_member")
}

func TestChannelNamesAreUniquePerTenant(t *testing.T) {
	me := person("member", false)
	srv, f := newChatServer(t, map[string]any{"ChannelNameTaken": true}, nil)
	checkCode(t, "create taken", call(srv.handleCreateChannel, me, `{"name":"Geral"}`, nil), 409, "chat.name_taken")
	if f.ran("CreateChannel") {
		t.Error("create taken: created anyway")
	}
	if a := f.rowArgs["ChannelNameTaken"]; a == nil || a[0] != testTenant || a[1] != "Geral" || a[2] != uuid.Nil {
		t.Errorf("create taken: check args = %v", a)
	}

	ch := uuid.New()
	srv, f = newChatServer(t, map[string]any{
		"ChannelNameTaken": false,
		"CreateChannel":    db.Channel{ID: ch, TenantID: testTenant, Kind: "public", Name: "ops"},
	}, nil)
	checkCode(t, "create free", call(srv.handleCreateChannel, me, `{"name":"ops"}`, nil), 201, "")

	rows := map[string]any{"GetMembership": membership(ch, me, "manager"), "GetChannel": openChannel(ch), "ChannelNameTaken": true}
	srv, f = newChatServer(t, rows, nil)
	checkCode(t, "rename taken", call(srv.handleUpdateChannel, me, `{"name":"GERAL"}`, map[string]string{"id": ch.String()}), 409, "chat.name_taken")
	if f.execArgs("UpdateChannelSettings") != nil {
		t.Error("rename taken: renamed anyway")
	}
	if a := f.rowArgs["ChannelNameTaken"]; a == nil || a[2] != ch {
		t.Errorf("rename taken: the channel itself must be excluded, args = %v", a)
	}
	// Keeping the current name skips the check.
	srv, f = newChatServer(t, rows, nil)
	checkCode(t, "same name", call(srv.handleUpdateChannel, me, `{"name":"ops","topic":"x"}`, map[string]string{"id": ch.String()}), 200, "")
	if f.ran("ChannelNameTaken") {
		t.Error("same name: checked anyway")
	}

	admin := person("owner", false)
	srv, f = newChatServer(t, map[string]any{"ChannelNameTaken": true}, nil)
	checkCode(t, "group taken", call(srv.handleCreateGroup, admin, `{"name":"Geral"}`, nil), 409, "chat.name_taken")
	if f.ran("CreateUserGroup") {
		t.Error("group taken: group created anyway")
	}
}

func TestStarChannel(t *testing.T) {
	me := person("member", false)
	ch := uuid.New()
	params := map[string]string{"id": ch.String()}
	srv, f := newChatServer(t, nil, nil)
	checkCode(t, "outsider", call(srv.handleStarChannel, me, `{"starred":true}`, params), 403, "chat.not_member")
	if f.execArgs("SetChannelStarred") != nil {
		t.Error("outsider: starred anyway")
	}
	srv, f = newChatServer(t, map[string]any{"GetMembership": membership(ch, me, "member")}, nil)
	checkCode(t, "member", call(srv.handleStarChannel, me, `{"starred":true}`, params), 200, "")
	if a := f.execArgs("SetChannelStarred"); a == nil || a[0] != ch || a[1] != me.ID || a[2] != true {
		t.Errorf("member: args = %v", a)
	}
}

func TestForwardRules(t *testing.T) {
	me := person("member", false)
	src, target := uuid.New(), uuid.New()
	srcMsg := db.Message{ID: uuid.New(), TenantID: testTenant, ChannelID: src, UserID: uuid.New(), Body: "original @channel", CreatedAt: time.Now()}
	params := map[string]string{"id": srcMsg.ID.String()}
	body := `{"channel_id":"` + target.String() + `"}`

	deleted := srcMsg
	deleted.DeletedAt.Valid = true
	srv, _ := newChatServer(t, map[string]any{"GetMessage": deleted, "GetMembership": membership(src, me, "member"), "GetChannel": openChannel(target)}, nil)
	checkCode(t, "deleted source", call(srv.handleForwardMessage, me, body, params), 404, "chat.not_found")

	srv, _ = newChatServer(t, map[string]any{"GetMessage": srcMsg, "GetChannel": openChannel(target)}, nil)
	checkCode(t, "not a member", call(srv.handleForwardMessage, me, body, params), 403, "chat.not_member")

	srv, f := newChatServer(t, map[string]any{"GetMessage": srcMsg, "GetMembership": membership(src, me, "member"), "GetChannel": archivedChannel(target)}, nil)
	checkCode(t, "archived target", call(srv.handleForwardMessage, me, body, params), 403, "chat.channel_archived")
	if f.ran("CreateMessage") {
		t.Error("archived target: posted anyway")
	}

	fid := uuid.New()
	srv, f = newChatServer(t, map[string]any{
		"GetMessage": srcMsg, "GetMembership": membership(src, me, "member"), "GetChannel": openChannel(target),
		"GetUserByID":   db.MailUser{ID: srcMsg.UserID, Name: "Ana", Email: "ana@example.com"},
		"CreateMessage": db.Message{ID: uuid.New(), TenantID: testTenant, ChannelID: target, UserID: me.ID, CreatedAt: time.Now()},
	}, map[string][]any{
		"ListAttachmentsByMessages": {db.ListAttachmentsByMessagesRow{MessageID: srcMsg.ID, FileID: fid, Name: "a.pdf", Size: 7}},
	})
	w := call(srv.handleForwardMessage, me, body, params)
	checkCode(t, "forward", w, 201, "")
	a := f.rowArgs["CreateMessage"]
	if a == nil || a[4] != "original @channel" || a[5] != false {
		t.Fatalf("forward: the body must be the original text, without calling @channel: %v", a)
	}
	var origin forwardedFrom
	if err := json.Unmarshal(a[6].(json.RawMessage), &origin); err != nil || origin.AuthorName != "Ana" || origin.MessageID != srcMsg.ID.String() || origin.ChannelName != "ops" {
		t.Errorf("forward: origin = %+v (%v)", origin, err)
	}
	if at := f.execArgs("AddMessageAttachment"); at == nil || at[1] != fid {
		t.Errorf("forward: attachment not copied: %v", at)
	}
	var dto messageDTO
	_ = json.Unmarshal(w.Body.Bytes(), &dto)
	if dto.ForwardedFrom == nil || strings.Contains(dto.Body, "Forwarded") {
		t.Errorf("forward: response = %s", w.Body)
	}
}

func dueScheduled(ch uuid.UUID, author db.MailUser, mention uuid.UUID, file uuid.UUID) db.ScheduledMessage {
	atts, _ := json.Marshal([]attachmentDTO{{FileID: file.String(), Name: "plan.pdf"}})
	return db.ScheduledMessage{
		ID: uuid.New(), TenantID: testTenant, ChannelID: ch, UserID: author.ID, Body: "later",
		SendAt: time.Now(), Attachments: atts, Mentions: []uuid.UUID{mention},
	}
}

func TestScheduledSendUsesTheLivePath(t *testing.T) {
	author := person("member", false)
	ch, mate, fid := uuid.New(), uuid.New(), uuid.New()
	sm := dueScheduled(ch, author, mate, fid)
	rows := map[string]any{
		"GetUserByID": author, "GetChannel": openChannel(ch), "GetMembership": membership(ch, author, "member"),
		"GetStorageFileInTenant": db.StorageFile{ID: fid, TenantID: testTenant, Name: "plan.pdf", Size: 9,
			OwnerUserID: pgtype.UUID{Bytes: author.ID, Valid: true}},
		"CreateMessage": db.Message{ID: uuid.New(), TenantID: testTenant, ChannelID: ch, UserID: author.ID, CreatedAt: time.Now()},
	}
	members := map[string][]any{"ListChannelMemberPrefs": {
		db.ListChannelMemberPrefsRow{UserID: author.ID, NotifPref: "all"},
		db.ListChannelMemberPrefsRow{UserID: mate, NotifPref: "mentions"},
	}}
	srv, f := newChatServer(t, rows, members)
	f.tags = map[string]string{"PurgeScheduledMessage": "DELETE 1"}
	if err := srv.SendScheduledMessage(context.Background(), sm); err != nil {
		t.Fatalf("send: %v", err)
	}
	if a := f.execArgs("AddMessageMentions"); a == nil || len(a[1].([]uuid.UUID)) != 1 || a[1].([]uuid.UUID)[0] != mate {
		t.Errorf("mentions not stored through the shared path: %v", a)
	}
	if a := f.execArgs("AddMessageAttachment"); a == nil || a[1] != fid || a[3] != int64(9) {
		t.Errorf("attachment not posted: %v", a)
	}
	if !f.ran("CreateMessage") {
		t.Error("message not created")
	}

	// Already claimed by another worker: nothing is posted.
	srv, f = newChatServer(t, rows, members)
	if err := srv.SendScheduledMessage(context.Background(), sm); err != ErrScheduledTaken {
		t.Errorf("claimed: err = %v", err)
	}
	if f.ran("CreateMessage") {
		t.Error("claimed: posted anyway")
	}

	// Archived since it was scheduled: dropped, and the author is told.
	arch := map[string]any{"GetUserByID": author, "GetChannel": archivedChannel(ch), "GetMembership": membership(ch, author, "member")}
	srv, f = newChatServer(t, arch, members)
	f.tags = map[string]string{"PurgeScheduledMessage": "DELETE 1"}
	if err := srv.SendScheduledMessage(context.Background(), sm); err != nil {
		t.Fatalf("archived: %v", err)
	}
	if f.ran("CreateMessage") || !f.ran("CreateNotification") {
		t.Errorf("archived: queries = %v", f.queried)
	}

	// The author left the channel.
	left := map[string]any{"GetUserByID": author, "GetChannel": openChannel(ch)}
	srv, f = newChatServer(t, left, members)
	f.tags = map[string]string{"PurgeScheduledMessage": "DELETE 1"}
	_ = srv.SendScheduledMessage(context.Background(), sm)
	if f.ran("CreateMessage") || !f.ran("CreateNotification") {
		t.Errorf("left: queries = %v", f.queried)
	}
}

func TestScheduleValidatesLikeASend(t *testing.T) {
	me := person("member", false)
	ch := uuid.New()
	at := time.Now().Add(time.Hour).UTC().Format(time.RFC3339)
	params := map[string]string{"id": ch.String()}
	rows := map[string]any{"GetMembership": membership(ch, me, "member"), "GetChannel": openChannel(ch)}
	srv, f := newChatServer(t, rows, nil)
	w := call(srv.handleScheduleMessage, me, `{"body":"x","send_at":"`+at+`","parent_id":"`+uuid.NewString()+`"}`, params)
	checkCode(t, "bad parent", w, 400, "chat.invalid_parent")
	srv, f = newChatServer(t, map[string]any{"GetMembership": membership(ch, me, "member"), "GetChannel": openChannel(ch),
		"GetStorageFileInTenant": db.StorageFile{ID: uuid.New(), TenantID: testTenant}}, nil)
	w = call(srv.handleScheduleMessage, me, `{"body":"x","send_at":"`+at+`","attachments":[{"file_id":"`+uuid.NewString()+`"}]}`, params)
	checkCode(t, "unreadable file", w, 403, "chat.file_forbidden")
	if f.ran("CreateScheduledMessage") {
		t.Error("unreadable file: scheduled anyway")
	}
}

func TestChatCallRoomNeedsChannelMembership(t *testing.T) {
	me := person("member", false)
	ch := uuid.New()
	room := map[string]any{"GetChannel": openChannel(ch)}
	srv, _ := newChatServer(t, room, nil)
	srv.EnableMeet("wss://meet.test", "key", "a-secret-of-at-least-thirty-two-bytes")
	checkCode(t, "outsider", call(srv.handleJoinMeet, me, `{"room":"chat-`+ch.String()+`"}`, nil), 403, "meet.forbidden")
	checkCode(t, "malformed", call(srv.handleJoinMeet, me, `{"room":"chat-nope"}`, nil), 403, "meet.forbidden")

	ctx := context.Background()
	if !srv.chatRoomMember(ctx, me, "beskos-1234") {
		t.Error("a non-chat room is not a chat room's business")
	}
	room["GetMembership"] = membership(ch, me, "member")
	srv, _ = newChatServer(t, room, nil)
	if !srv.chatRoomMember(ctx, me, "chat-"+ch.String()) {
		t.Error("member refused")
	}
	srv, _ = newChatServer(t, map[string]any{"GetMembership": membership(ch, me, "member")}, nil)
	if srv.chatRoomMember(ctx, me, "chat-"+ch.String()) {
		t.Error("a channel of another tenant admitted")
	}
}

func TestDTOCarriesMentionsAndPins(t *testing.T) {
	me, other := uuid.New(), uuid.New()
	raw := []rawMsg{
		{ID: uuid.New(), UserID: other, CreatedAt: time.Now(), MentionsAll: true},
		{ID: uuid.New(), UserID: other, CreatedAt: time.Now()},
		{ID: uuid.New(), UserID: me, CreatedAt: time.Now(), MentionsAll: true},
	}
	raw[1].PinnedAt.Valid = true
	ex := msgExtras{
		mentions:  []db.ListMentionsByMessagesRow{{MessageID: raw[1].ID, UserID: me}},
		reactions: []db.ListReactionsByMessagesRow{{MessageID: raw[1].ID, Emoji: "x", UserID: other, UserName: "Bo"}},
	}
	out := buildMessages(raw, ex, me, false)
	if !*out[0].MentionsMe || !*out[1].MentionsMe || *out[2].MentionsMe {
		t.Errorf("mentions_me = %v %v %v", *out[0].MentionsMe, *out[1].MentionsMe, *out[2].MentionsMe)
	}
	if !out[1].Pinned || out[0].Pinned || out[0].Mentions == nil {
		t.Errorf("pinned/mentions: %+v", out)
	}
	if r := out[1].Reactions; len(r) != 1 || r[0].UserNames[0] != "Bo" || r[0].Users[0] != other.String() {
		t.Errorf("reactions = %+v", r)
	}
}
