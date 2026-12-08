package httpapi

// The outbox handlers: when a send is due (on the server's clock), what canceling does to a pending
// and to a failed row, and the release of a scheduled draft opened for editing. The database is a
// fake DBTX whose UPDATEs affect the number of rows the test chooses per query name.

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/beskosorg/beskos/backend/internal/billing"
	"github.com/beskosorg/beskos/backend/internal/db"
	"github.com/beskosorg/beskos/backend/internal/edition"
)

func intPtr(n int) *int { return &n }

func TestOutboxSendAtUsesTheServerClock(t *testing.T) {
	now := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)
	cases := []struct {
		name   string
		undo   *int
		sendAt string
		want   time.Time
		ok     bool
	}{
		{"undo window", intPtr(5000), "", now.Add(5 * time.Second), true},
		{"undo wins over a client time", intPtr(5000), now.Add(10 * time.Minute).Format(time.RFC3339), now.Add(5 * time.Second), true},
		{"undo window is bounded", intPtr(int(time.Hour / time.Millisecond)), "", now.Add(maxUndoWindow), true},
		{"zero undo sends now", intPtr(0), "", now, true},
		{"negative undo", intPtr(-1), "", time.Time{}, false},
		{"scheduled", nil, now.Add(24 * time.Hour).Format(time.RFC3339), now.Add(24 * time.Hour), true},
		{"scheduled in the past goes now", nil, now.Add(-time.Hour).Format(time.RFC3339), now, true},
		{"old client: send_at only", nil, now.Add(5 * time.Second).Format(time.RFC3339), now.Add(5 * time.Second), true},
		{"nothing", nil, "", time.Time{}, false},
		{"garbage", nil, "tomorrow", time.Time{}, false},
	}
	for _, c := range cases {
		got, ok := outboxSendAt(now, c.undo, c.sendAt)
		if ok != c.ok || !got.Equal(c.want) {
			t.Errorf("%s: got %s ok=%v, want %s ok=%v", c.name, got, ok, c.want, c.ok)
		}
	}
}

// outboxDB answers each UPDATE with the row count set for its query name, and records the args.
type outboxDB struct {
	affected map[string]int64
	execs    []recordedExec
}

func (f *outboxDB) Exec(_ context.Context, sql string, args ...any) (pgconn.CommandTag, error) {
	f.execs = append(f.execs, recordedExec{sql: sql, args: args})
	for name, n := range f.affected {
		if strings.Contains(sql, "name: "+name+" ") {
			return pgconn.NewCommandTag("UPDATE " + strconv.FormatInt(n, 10)), nil
		}
	}
	return pgconn.NewCommandTag("UPDATE 0"), nil
}

func (f *outboxDB) Query(context.Context, string, ...any) (pgx.Rows, error) {
	return nil, errors.New("outboxDB: Query not supported")
}

func (f *outboxDB) QueryRow(context.Context, string, ...any) pgx.Row { return nil }

func newOutboxServer(affected map[string]int64) (*Server, *outboxDB) {
	f := &outboxDB{affected: affected}
	srv := NewServer(db.New(f), nil, nil, nil, nil,
		billing.ManualProvider{}, billing.Settings{}, edition.CommunityCapabilities())
	return srv, f
}

func TestReleaseOutboxDraftCancelsTheOwnersPendingSend(t *testing.T) {
	srv, f := newOutboxServer(map[string]int64{"CancelOutboxForDraft": 1})
	me := person("member", false)
	w := call(srv.handleReleaseOutboxDraft, me, `{"email_id":"M42"}`, nil)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"canceled":true`) {
		t.Fatalf("got %d %s", w.Code, w.Body)
	}
	args := f.execs[0].args
	if args[0] != "M42" || args[1] != me.ID || args[2] != me.TenantID {
		t.Errorf("the cancel must be scoped to the draft, the person and the tenant, got %v", args)
	}
}

func TestReleaseOutboxDraftWithoutSchedule(t *testing.T) {
	srv, _ := newOutboxServer(nil)
	w := call(srv.handleReleaseOutboxDraft, person("member", false), `{"email_id":"M42"}`, nil)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"canceled":false`) {
		t.Fatalf("got %d %s", w.Code, w.Body)
	}
	w = call(srv.handleReleaseOutboxDraft, person("member", false), `{}`, nil)
	if w.Code != http.StatusBadRequest || errCode(w) != "outbox.invalid" {
		t.Fatalf("a missing email_id must be refused, got %d %s", w.Code, w.Body)
	}
}

func TestCancelOutbox(t *testing.T) {
	id := uuid.New().String()
	cases := []struct {
		name     string
		affected map[string]int64
		code     int
		body     string
	}{
		{"pending is canceled", map[string]int64{"CancelOutbox": 1}, http.StatusOK, `"canceled"`},
		{"failed is dismissed", map[string]int64{"DismissFailedOutbox": 1}, http.StatusOK, `"dismissed"`},
		{"already sent", nil, http.StatusConflict, "outbox.too_late"},
	}
	for _, c := range cases {
		srv, _ := newOutboxServer(c.affected)
		w := call(srv.handleCancelOutbox, person("member", false), "", map[string]string{"id": id})
		if w.Code != c.code || !strings.Contains(w.Body.String(), c.body) {
			t.Errorf("%s: got %d %s", c.name, w.Code, w.Body)
		}
	}
}
