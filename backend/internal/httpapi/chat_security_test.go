package httpapi

// Chat authorization and input limits: who may attach a file, reply, edit, schedule, manage
// webhooks and post through one, and what a download serves inline. The database is a fake DBTX
// that answers each single-row query from a per-name table (no entry means no row) and each list
// query from a per-name list.

import (
	"context"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/beskosorg/beskos/backend/internal/billing"
	"github.com/beskosorg/beskos/backend/internal/db"
	"github.com/beskosorg/beskos/backend/internal/edition"
)

type chatDB struct {
	fakeDB
	rows    map[string]any    // sqlc query name -> the one row it returns
	lists   map[string][]any  // sqlc query name -> the rows it returns
	tags    map[string]string // sqlc query name -> the command tag its Exec returns ("DELETE 1")
	queried []string          // names of the queries run, in order
	rowArgs map[string][]any  // sqlc query name -> arguments of its last single-row run
}

func queryName(sql string) string {
	const tag = "-- name: "
	i := strings.Index(sql, tag)
	if i < 0 {
		return ""
	}
	rest := sql[i+len(tag):]
	return rest[:strings.IndexByte(rest, ' ')]
}

func (f *chatDB) QueryRow(_ context.Context, sql string, args ...any) pgx.Row {
	name := queryName(sql)
	f.queried = append(f.queried, name)
	if f.rowArgs == nil {
		f.rowArgs = map[string][]any{}
	}
	f.rowArgs[name] = args
	if v, ok := f.rows[name]; ok {
		return valueRow{v}
	}
	return noRow{}
}

func (f *chatDB) Query(_ context.Context, sql string, _ ...any) (pgx.Rows, error) {
	f.queried = append(f.queried, queryName(sql))
	return &structRows{data: f.lists[queryName(sql)]}, nil
}

func (f *chatDB) Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error) {
	tag, err := f.fakeDB.Exec(ctx, sql, args...)
	if t, ok := f.tags[queryName(sql)]; ok {
		return pgconn.NewCommandTag(t), err
	}
	return tag, err
}

// execArgs returns the arguments of the first Exec of the named query (nil when it never ran).
func (f *chatDB) execArgs(name string) []any {
	for _, e := range f.execs {
		if queryName(e.sql) == name {
			return e.args
		}
	}
	return nil
}

func (f *chatDB) ran(name string) bool {
	for _, q := range f.queried {
		if q == name {
			return true
		}
	}
	return false
}

type noRow struct{}

func (noRow) Scan(...any) error { return pgx.ErrNoRows }

// structRows serves whole struct rows, one column per field.
type structRows struct {
	pgx.Rows
	data []any
	i    int
}

func (r *structRows) Next() bool { r.i++; return r.i <= len(r.data) }
func (r *structRows) Close()     {}
func (r *structRows) Err() error { return nil }
func (r *structRows) Scan(dest ...any) error {
	return valueRow{r.data[r.i-1]}.Scan(dest...)
}

func newChatServer(t *testing.T, rows map[string]any, lists map[string][]any) (*Server, *chatDB) {
	f := &chatDB{rows: rows, lists: lists}
	srv := NewServer(db.New(f), fakeStalwart(t), nil, nil, nil,
		billing.ManualProvider{}, billing.Settings{}, edition.CommunityCapabilities())
	return srv, f
}

func membership(channel uuid.UUID, user db.MailUser, role string) db.ChannelMember {
	return db.ChannelMember{ChannelID: channel, TenantID: user.TenantID, UserID: user.ID, Role: role}
}

func openChannel(id uuid.UUID) db.Channel {
	return db.Channel{ID: id, TenantID: testTenant, Kind: "public", Name: "ops", Topic: "keep", Listed: true, AddPolicy: "open"}
}

func archivedChannel(id uuid.UUID) db.Channel {
	ch := openChannel(id)
	ch.ArchivedAt = pgtype.Timestamptz{Time: time.Now(), Valid: true}
	return ch
}

func checkCode(t *testing.T, name string, w *httptest.ResponseRecorder, status int, code string) {
	t.Helper()
	if w.Code != status || errCode(w) != code {
		t.Errorf("%s: got %d %q, want %d %q (%s)", name, w.Code, errCode(w), status, code, w.Body)
	}
}

// ---- S1: downloads never render active content inline ----

func TestSetDownloadHeaders(t *testing.T) {
	for _, c := range []struct {
		name, file  string
		inline      bool
		ct, dispPfx string
	}{
		{"html asked inline", "x.html", true, "application/octet-stream", "attachment"},
		{"svg asked inline", "x.svg", true, "application/octet-stream", "attachment"},
		{"png asked inline", "x.png", true, "image/png", "inline"},
		{"pdf asked inline", "x.pdf", true, "application/pdf", "inline"},
		{"png as download", "x.png", false, "application/octet-stream", "attachment"},
	} {
		w := httptest.NewRecorder()
		setDownloadHeaders(w, c.file, c.inline)
		h := w.Header()
		if h.Get("X-Content-Type-Options") != "nosniff" {
			t.Errorf("%s: nosniff missing", c.name)
		}
		if h.Get("Content-Type") != c.ct || !strings.HasPrefix(h.Get("Content-Disposition"), c.dispPfx) {
			t.Errorf("%s: got %q / %q", c.name, h.Get("Content-Type"), h.Get("Content-Disposition"))
		}
	}
}

// ---- S2: a message or bookmark only carries files the sender can read ----

func TestSendAttachmentRequiresReadableFile(t *testing.T) {
	me := person("member", false)
	ch := uuid.New()
	fid := uuid.New()
	base := func() map[string]any {
		return map[string]any{
			"GetMembership": membership(ch, me, "member"),
			"GetChannel":    openChannel(ch),
			"CreateMessage": db.Message{ID: uuid.New(), TenantID: testTenant, ChannelID: ch, UserID: me.ID, CreatedAt: time.Now()},
		}
	}
	body := `{"body":"see","attachments":[{"file_id":"` + fid.String() + `","name":"a.pdf"}]}`
	params := map[string]string{"id": ch.String()}

	// Someone else's file in the tenant, not shared with me.
	rows := base()
	rows["GetStorageFileInTenant"] = db.StorageFile{ID: fid, TenantID: testTenant, Name: "a.pdf"}
	srv, f := newChatServer(t, rows, nil)
	checkCode(t, "unshared file", call(srv.handleSendMessage, me, body, params), 403, "chat.file_forbidden")
	if f.ran("CreateMessage") {
		t.Error("unshared file: the message was created anyway")
	}

	// A file "owned" by my id but stored under another tenant: the tenant lookup finds nothing.
	rows = base()
	rows["GetStorageFile"] = db.StorageFile{ID: fid, TenantID: uuid.New(), Name: "a.pdf"}
	srv, _ = newChatServer(t, rows, nil)
	checkCode(t, "other tenant", call(srv.handleSendMessage, me, body, params), 403, "chat.file_forbidden")

	// My own file (a fresh chat upload or a Drive file): attached with its real size.
	mine := pgtype.UUID{Bytes: me.ID, Valid: true}
	rows = base()
	rows["GetStorageFileInTenant"] = db.StorageFile{ID: fid, TenantID: testTenant, OwnerUserID: mine, Name: "a.pdf", Size: 42}
	srv, f = newChatServer(t, rows, nil)
	checkCode(t, "own file", call(srv.handleSendMessage, me, body, params), 201, "")
	if a := f.execArgs("AddMessageAttachment"); a == nil || a[1] != fid || a[3] != int64(42) {
		t.Errorf("own file: attachment args = %v", a)
	}

	// A file shared with me.
	rows = base()
	rows["GetStorageFileInTenant"] = db.StorageFile{ID: fid, TenantID: testTenant, Name: "a.pdf"}
	share := db.StorageShare{ID: uuid.New(), FileID: fid, TenantID: testTenant, Principal: me.Email, Level: "viewer"}
	srv, f = newChatServer(t, rows, map[string][]any{"ListSharesByFile": {share}})
	checkCode(t, "shared file", call(srv.handleSendMessage, me, body, params), 201, "")
	if f.execArgs("AddMessageAttachment") == nil {
		t.Error("shared file: not attached")
	}

	// A file shared with me that its owner has moved to the trash.
	rows = base()
	rows["GetStorageFileInTenant"] = db.StorageFile{ID: fid, TenantID: testTenant, Name: "a.pdf",
		DeletedAt: pgtype.Timestamptz{Time: time.Now(), Valid: true}}
	srv, f = newChatServer(t, rows, map[string][]any{"ListSharesByFile": {share}})
	checkCode(t, "trashed shared file", call(srv.handleSendMessage, me, body, params), 403, "chat.file_forbidden")
	if f.ran("CreateMessage") {
		t.Error("trashed shared file: the message was created anyway")
	}
}

func TestBookmarkFileRequiresReadableFile(t *testing.T) {
	me := person("member", false)
	ch, fid := uuid.New(), uuid.New()
	rows := map[string]any{
		"GetMembership":          membership(ch, me, "member"),
		"GetStorageFileInTenant": db.StorageFile{ID: fid, TenantID: testTenant},
	}
	srv, f := newChatServer(t, rows, nil)
	w := call(srv.handleAddBookmark, me, `{"kind":"file","file_id":"`+fid.String()+`"}`, map[string]string{"id": ch.String()})
	checkCode(t, "unshared bookmark", w, 403, "chat.file_forbidden")
	if f.ran("CreateChannelBookmark") {
		t.Error("unshared bookmark: created anyway")
	}
}

// ---- S4: webhooks are managed by channel managers; posts respect archive; tokens stay out of logs ----

func TestWebhookManagementNeedsManager(t *testing.T) {
	me := person("member", false)
	ch := uuid.New()
	params := map[string]string{"id": ch.String()}
	rows := map[string]any{"GetMembership": membership(ch, me, "member"), "GetChannel": openChannel(ch)}
	srv, _ := newChatServer(t, rows, nil)
	checkCode(t, "member creates", call(srv.handleCreateWebhook, me, `{"name":"ci"}`, params), 403, "chat.not_manager")
	checkCode(t, "member lists", call(srv.handleListWebhooks, me, ``, params), 403, "chat.not_manager")

	hook := db.ChatWebhook{ID: uuid.New(), TenantID: testTenant, ChannelID: ch, Token: "t", Name: "ci", CreatedBy: uuid.New()}
	rows["GetWebhook"] = hook
	srv, f := newChatServer(t, rows, nil)
	checkCode(t, "member deletes", call(srv.handleDeleteWebhook, me, ``, map[string]string{"id": hook.ID.String()}), 403, "chat.not_manager")
	if f.execArgs("DeleteWebhook") != nil {
		t.Error("member deletes: deleted anyway")
	}

	rows["GetMembership"] = membership(ch, me, "manager")
	srv, f = newChatServer(t, rows, nil)
	checkCode(t, "manager deletes", call(srv.handleDeleteWebhook, me, ``, map[string]string{"id": hook.ID.String()}), 200, "")
	if f.execArgs("DeleteWebhook") == nil {
		t.Error("manager deletes: not deleted")
	}

	// Not a member of the webhook's channel at all (another channel's manager).
	delete(rows, "GetMembership")
	srv, _ = newChatServer(t, rows, nil)
	checkCode(t, "outsider deletes", call(srv.handleDeleteWebhook, me, ``, map[string]string{"id": hook.ID.String()}), 403, "chat.not_member")
}

func TestInboundWebhookRefusesArchivedChannel(t *testing.T) {
	ch := uuid.New()
	hook := db.ChatWebhook{ID: uuid.New(), TenantID: testTenant, ChannelID: ch, Token: "tok", Name: "ci", CreatedBy: uuid.New()}
	srv, f := newChatServer(t, map[string]any{"GetWebhookByToken": hook, "GetChannel": archivedChannel(ch)}, nil)
	w := call(srv.handleInboundWebhook, db.MailUser{}, `{"text":"deploy done"}`, map[string]string{"token": "tok"})
	checkCode(t, "archived", w, 403, "chat.channel_archived")
	if f.ran("CreateBotMessage") {
		t.Error("archived: bot message created anyway")
	}

	srv, _ = newChatServer(t, map[string]any{"GetWebhookByToken": hook, "GetChannel": openChannel(ch)}, nil)
	long := `{"text":"` + strings.Repeat("a", chatMaxBodyRunes+1) + `"}`
	checkCode(t, "too long", call(srv.handleInboundWebhook, db.MailUser{}, long, map[string]string{"token": "tok"}), 413, "chat.too_long")
}

func TestRequestLogRedactsPathTokens(t *testing.T) {
	for in, want := range map[string]string{
		"/api/public/chat/hook/s3cret":             "/api/public/chat/hook/REDACTED",
		"/api/public/files/s3cret/download?x=1":    "/api/public/files/REDACTED/download?x=1",
		"/api/chat/channels/abc/messages?token=s3": "/api/chat/channels/abc/messages?token=REDACTED",
		"/api/chat/channels":                       "/api/chat/channels",
	} {
		u, _ := url.Parse(in)
		if got := redactSensitiveQuery(u); got != want {
			t.Errorf("%s: got %s, want %s", in, got, want)
		}
	}
}

// ---- S5: replies, edits and scheduled sends ----

func TestReplyParentMustBeTopLevelOfSameChannel(t *testing.T) {
	me := person("member", false)
	ch := uuid.New()
	params := map[string]string{"id": ch.String()}
	pid := uuid.New()
	for _, c := range []struct {
		name   string
		parent db.Message
	}{
		{"other channel", db.Message{ID: pid, TenantID: testTenant, ChannelID: uuid.New()}},
		{"a reply", db.Message{ID: pid, TenantID: testTenant, ChannelID: ch, ParentID: pgUUID(uuid.New())}},
	} {
		srv, f := newChatServer(t, map[string]any{
			"GetMembership": membership(ch, me, "member"), "GetChannel": openChannel(ch), "GetMessage": c.parent,
		}, nil)
		checkCode(t, c.name, call(srv.handleSendMessage, me, `{"body":"hi","parent_id":"`+pid.String()+`"}`, params), 400, "chat.invalid_parent")
		if f.ran("CreateMessage") {
			t.Errorf("%s: created anyway", c.name)
		}
	}
	srv, _ := newChatServer(t, map[string]any{"GetMembership": membership(ch, me, "member"), "GetChannel": openChannel(ch)}, nil)
	checkCode(t, "missing parent", call(srv.handleSendMessage, me, `{"body":"hi","parent_id":"`+pid.String()+`"}`, params), 400, "chat.invalid_parent")
	checkCode(t, "too long", call(srv.handleSendMessage, me, `{"body":"`+strings.Repeat("\u00e9", chatMaxBodyRunes+1)+`"}`, params), 413, "chat.too_long")
}

func TestEditRules(t *testing.T) {
	me := person("member", false)
	ch, mid := uuid.New(), uuid.New()
	mine := db.Message{ID: mid, TenantID: testTenant, ChannelID: ch, UserID: me.ID, Body: "old"}
	params := map[string]string{"id": mid.String()}
	body := `{"body":"new"}`

	srv, f := newChatServer(t, map[string]any{"GetMessage": mine, "GetChannel": openChannel(ch)}, nil)
	checkCode(t, "former member", call(srv.handleEditMessage, me, body, params), 403, "chat.not_member")
	if f.ran("EditMessage") {
		t.Error("former member: edited anyway")
	}

	srv, f = newChatServer(t, map[string]any{"GetMessage": mine, "GetMembership": membership(ch, me, "member"), "GetChannel": archivedChannel(ch)}, nil)
	checkCode(t, "archived", call(srv.handleEditMessage, me, body, params), 403, "chat.channel_archived")
	if f.ran("EditMessage") {
		t.Error("archived: edited anyway")
	}

	bot := mine
	bot.BotName = "ci"
	srv, f = newChatServer(t, map[string]any{"GetMessage": bot, "GetMembership": membership(ch, me, "member"), "GetChannel": openChannel(ch)}, nil)
	checkCode(t, "bot row", call(srv.handleEditMessage, me, body, params), 404, "chat.not_found")
	if f.ran("EditMessage") {
		t.Error("bot row: edited anyway")
	}

	srv, _ = newChatServer(t, map[string]any{
		"GetMessage": mine, "GetMembership": membership(ch, me, "member"), "GetChannel": openChannel(ch),
		"EditMessage": db.Message{ID: mid, TenantID: testTenant, ChannelID: ch, UserID: me.ID, Body: "new"},
	}, nil)
	checkCode(t, "own message", call(srv.handleEditMessage, me, body, params), 200, "")
}

func TestScheduleRefusesArchivedChannel(t *testing.T) {
	me := person("member", false)
	ch := uuid.New()
	srv, f := newChatServer(t, map[string]any{"GetMembership": membership(ch, me, "member"), "GetChannel": archivedChannel(ch)}, nil)
	at := time.Now().Add(time.Hour).UTC().Format(time.RFC3339)
	checkCode(t, "archived", call(srv.handleScheduleMessage, me, `{"body":"later","send_at":"`+at+`"}`, map[string]string{"id": ch.String()}), 403, "chat.channel_archived")
	if f.ran("CreateScheduledMessage") {
		t.Error("archived: scheduled anyway")
	}
}

// ---- Bug 8: PATCH keeps what the request leaves out ----

func TestUpdateChannelKeepsOmittedTopic(t *testing.T) {
	me := person("member", false)
	ch := uuid.New()
	cur := openChannel(ch)
	cur.Listed = false
	rows := map[string]any{"GetMembership": membership(ch, me, "manager"), "GetChannel": cur, "ChannelNameTaken": false}
	params := map[string]string{"id": ch.String()}
	for _, c := range []struct {
		name, body, topic string
		listed            bool
	}{
		{"topic omitted", `{"name":"ops2"}`, "keep", false},
		{"topic cleared", `{"topic":""}`, "", false},
		{"topic changed", `{"topic":" new "}`, "new", false},
		{"listed set", `{"listed":true}`, "keep", true},
	} {
		srv, f := newChatServer(t, rows, nil)
		checkCode(t, c.name, call(srv.handleUpdateChannel, me, c.body, params), 200, "")
		a := f.execArgs("UpdateChannelSettings")
		if a == nil || a[3] != c.topic || a[4] != c.listed {
			t.Errorf("%s: settings args = %v", c.name, a)
		}
	}
}

// structRows must hand sqlc a full row: guard the helper against a field-count drift.
func TestStructRowsScansWholeRow(t *testing.T) {
	r := &structRows{data: []any{db.StorageShare{Principal: "p"}}}
	if !r.Next() {
		t.Fatal("no row")
	}
	var s db.StorageShare
	dest := []any{&s.ID, &s.FileID, &s.TenantID, &s.Principal, &s.Level}
	if err := r.Scan(dest...); err != nil || s.Principal != "p" {
		t.Fatalf("scan: %v %+v", err, s)
	}
}
