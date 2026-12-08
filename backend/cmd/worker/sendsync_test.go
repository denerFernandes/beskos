package main

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/beskosorg/beskos/backend/internal/db"
)

// --- fakes --------------------------------------------------------------------------------------

// syncDB answers the three queries the job makes: the database day, the domain list, and the
// raise. Raises are recorded with the counter semantics of RaiseMailSent (set to at least N).
type syncDB struct {
	db.DBTX
	day      time.Time
	domains  []db.Domain
	listErr  error
	counters map[uuid.UUID]int32
	raises   []db.RaiseMailSentParams
}

func (f *syncDB) QueryRow(context.Context, string, ...any) pgx.Row {
	return dayRow{f.day}
}

func (f *syncDB) Query(context.Context, string, ...any) (pgx.Rows, error) {
	if f.listErr != nil {
		return nil, f.listErr
	}
	return &domainRows{rows: f.domains}, nil
}

func (f *syncDB) Exec(_ context.Context, _ string, args ...any) (pgconn.CommandTag, error) {
	p := db.RaiseMailSentParams{TenantID: args[0].(uuid.UUID), Day: args[1].(pgtype.Date), Sent: args[2].(int32)}
	f.raises = append(f.raises, p)
	if p.Sent > f.counters[p.TenantID] {
		f.counters[p.TenantID] = p.Sent
		return pgconn.NewCommandTag("INSERT 0 1"), nil
	}
	return pgconn.NewCommandTag("INSERT 0 0"), nil
}

type dayRow struct{ day time.Time }

func (r dayRow) Scan(dest ...any) error {
	*dest[0].(*pgtype.Date) = pgtype.Date{Time: r.day, Valid: true}
	return nil
}

type domainRows struct {
	pgx.Rows
	rows []db.Domain
	next int
}

func (r *domainRows) Next() bool { r.next++; return r.next <= len(r.rows) }
func (r *domainRows) Close()     {}
func (r *domainRows) Err() error { return nil }
func (r *domainRows) Scan(dest ...any) error {
	d := r.rows[r.next-1]
	*dest[0].(*uuid.UUID) = d.ID
	*dest[1].(*uuid.UUID) = d.TenantID
	*dest[2].(*string) = d.Domain
	return nil
}

type fakeMetrics struct {
	sent      map[string]int64
	fail      map[string]error
	missing   map[string]bool
	lookupErr error
	lookups   int
	asked     [][]string
	windows   [][2]time.Time
}

func (f *fakeMetrics) SentByConfigSet(_ context.Context, sets []string, from, until time.Time) (map[string]int64, map[string]error) {
	f.asked = append(f.asked, sets)
	f.windows = append(f.windows, [2]time.Time{from, until})
	sent, failed := map[string]int64{}, map[string]error{}
	for _, s := range sets {
		if err := f.fail[s]; err != nil {
			failed[s] = err
		} else {
			sent[s] = f.sent[s]
		}
	}
	return sent, failed
}

func (f *fakeMetrics) ConfigurationSetExists(context.Context, string) (bool, error) {
	f.lookups++
	return true, f.lookupErr
}

type missingAware struct{ *fakeMetrics }

func (m missingAware) ConfigurationSetExists(_ context.Context, name string) (bool, error) {
	m.lookups++
	return !m.missing[name], nil
}

var (
	tenantA = uuid.MustParse("00000000-0000-0000-0000-00000000000a")
	tenantB = uuid.MustParse("00000000-0000-0000-0000-00000000000b")
	today   = time.Date(2026, 12, 8, 0, 0, 0, 0, time.UTC)
)

func newTestSync(store *syncDB, m sendMetrics, now time.Time) (*sendSync, *[]string) {
	var logs []string
	s := newSendSync(db.New(store), m)
	s.now = func() time.Time { return now }
	s.logf = func(format string, args ...any) { logs = append(logs, fmt.Sprintf(format, args...)) }
	return s, &logs
}

func twoTenants() *syncDB {
	return &syncDB{day: today, counters: map[uuid.UUID]int32{}, domains: []db.Domain{
		{ID: uuid.New(), TenantID: tenantA, Domain: "alpha.example"},
		{ID: uuid.New(), TenantID: tenantA, Domain: "alpha-two.example"},
		{ID: uuid.New(), TenantID: tenantB, Domain: "beta.example"},
	}}
}

// --- pure functions -----------------------------------------------------------------------------

func TestSESDayWindowIsTheCounterDayInUTC(t *testing.T) {
	from, until := sesDayWindow(time.Date(2026, 12, 8, 0, 0, 0, 0, time.UTC))
	if !from.Equal(today) || !until.Equal(today.AddDate(0, 0, 1)) {
		t.Fatalf("window %s .. %s", from, until)
	}
}

func TestTenantConfigSetsGroupsAndDeduplicates(t *testing.T) {
	got := tenantConfigSets([]db.Domain{
		{TenantID: tenantA, Domain: "b.example"},
		{TenantID: tenantA, Domain: "A.example"},
		{TenantID: tenantA, Domain: "a.example"}, // same set name as A.example
		{TenantID: tenantB, Domain: "c.example"},
	})
	want := map[uuid.UUID][]string{tenantA: {"a-example", "b-example"}, tenantB: {"c-example"}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v, want %v", got, want)
	}
}

func TestTenantTotalSumsAndKeepsTheLowerBound(t *testing.T) {
	boom := errors.New("boom")
	total, failed := tenantTotal([]string{"a", "b", "c"}, map[string]int64{"a": 4, "c": 6}, map[string]error{"b": boom})
	if total != 10 || !errors.Is(failed, boom) {
		t.Fatalf("total %d failed %v", total, failed)
	}
}

// --- the job ------------------------------------------------------------------------------------

// The counter becomes max(ours, SES), summed across a tenant's domains, and a second pass with the
// same figure changes nothing.
func TestPassRaisesToTheSESFigureAcrossDomains(t *testing.T) {
	store := twoTenants()
	store.counters[tenantB] = 50 // our own paths already counted more than SES saw
	m := &fakeMetrics{sent: map[string]int64{"alpha-example": 30, "alpha-two-example": 12, "beta-example": 20}}
	s, _ := newTestSync(store, m, today.Add(10*time.Hour))

	if raised := s.pass(t.Context()); raised != 1 {
		t.Fatalf("raised %d counters, want 1", raised)
	}
	if store.counters[tenantA] != 42 || store.counters[tenantB] != 50 {
		t.Fatalf("counters %v, want A=42 B=50", store.counters)
	}
	if len(m.asked) != 1 || len(m.asked[0]) != 3 {
		t.Fatalf("SES asked %v, want one call with all three sets", m.asked)
	}
	if w := m.windows[0]; !w[0].Equal(today) || !w[1].Equal(today.AddDate(0, 0, 1)) {
		t.Fatalf("window %v", w)
	}
	for _, r := range store.raises {
		if r.Day.Time != today {
			t.Fatalf("raise for day %s, want %s", r.Day.Time, today)
		}
	}
	if raised := s.pass(t.Context()); raised != 0 {
		t.Fatalf("second pass raised %d, want 0 (idempotent)", raised)
	}
	if m.lookups != 3 {
		t.Fatalf("existence looked up %d times, want 3 (cached after the first pass)", m.lookups)
	}
}

// Just after midnight the database day and the UTC day can disagree; the pass must not write one
// day's figure into the other's row.
func TestPassSkipsWhenTheDaysDisagree(t *testing.T) {
	store := twoTenants()
	m := &fakeMetrics{sent: map[string]int64{"alpha-example": 30}}
	s, logs := newTestSync(store, m, today.AddDate(0, 0, 1).Add(time.Minute))
	s.pass(t.Context())
	s.pass(t.Context())
	if len(store.raises) != 0 || len(m.asked) != 0 {
		t.Fatalf("raised %v / asked SES %v on a mismatched day", store.raises, m.asked)
	}
	if len(*logs) != 1 || !strings.Contains((*logs)[0], "SKIPPING") {
		t.Fatalf("want one SKIPPING line, got %q", *logs)
	}
}

// A missing configuration set is named once, not on every pass, and its tenant is not a failure.
func TestMissingConfigSetIsLoggedOnce(t *testing.T) {
	store := twoTenants()
	m := missingAware{&fakeMetrics{
		sent:    map[string]int64{"alpha-example": 5, "beta-example": 9},
		missing: map[string]bool{"alpha-two-example": true},
	}}
	s, logs := newTestSync(store, m, today.Add(time.Hour))
	for i := 0; i < 3; i++ {
		s.pass(t.Context())
	}
	var named int
	for _, l := range *logs {
		if strings.Contains(l, "alpha-two-example does not exist") {
			named++
		}
		if strings.Contains(l, "FAILING") {
			t.Fatalf("a missing set is not a failure: %q", l)
		}
	}
	if named != 1 {
		t.Fatalf("missing set named %d times, want 1: %q", named, *logs)
	}
	if m.lookups != 3 {
		t.Fatalf("looked up %d times, want 3 (the missing set is not rechecked within a day)", m.lookups)
	}
	if store.counters[tenantA] != 5 {
		t.Fatalf("tenant A = %d, want 5", store.counters[tenantA])
	}
}

// Law 2.8: one tenant's SES read failing every pass escalates at the threshold, the other tenant
// keeps syncing, and recovery is announced once.
func TestTenantFailureEscalatesAndRecovers(t *testing.T) {
	store := twoTenants()
	m := &fakeMetrics{
		sent: map[string]int64{"alpha-example": 1, "alpha-two-example": 1, "beta-example": 7},
		fail: map[string]error{"beta-example": errors.New("HTTP 400")},
	}
	s, logs := newTestSync(store, m, today.Add(time.Hour))
	for i := 1; i < sendSyncFailuresBeforeAlarm; i++ {
		s.pass(t.Context())
	}
	if hasLine(*logs, "FAILING") {
		t.Fatalf("alarmed before the threshold: %q", *logs)
	}
	s.pass(t.Context())
	if !hasLine(*logs, "FAILING for tenant "+tenantB.String()) {
		t.Fatalf("no escalation for tenant B: %q", *logs)
	}
	if hasLine(*logs, tenantA.String()) {
		t.Fatalf("tenant A was healthy: %q", *logs)
	}
	if store.counters[tenantA] != 2 {
		t.Fatalf("tenant A = %d, want 2", store.counters[tenantA])
	}

	delete(m.fail, "beta-example")
	*logs = nil
	s.pass(t.Context())
	s.pass(t.Context())
	if n := countLines(*logs, "RECOVERED"); n != 1 {
		t.Fatalf("recovery announced %d times, want 1: %q", n, *logs)
	}
	if store.counters[tenantB] != 7 {
		t.Fatalf("tenant B = %d after recovery, want 7", store.counters[tenantB])
	}
}

// A failed existence lookup counts against the tenant too: it is a read that did not happen.
func TestLookupErrorCountsAsFailure(t *testing.T) {
	store := twoTenants()
	m := &fakeMetrics{lookupErr: errors.New("throttled")}
	s, logs := newTestSync(store, m, today.Add(time.Hour))
	for i := 0; i < sendSyncFailuresBeforeAlarm; i++ {
		s.pass(t.Context())
	}
	if countLines(*logs, "FAILING") != 2 {
		t.Fatalf("want both tenants escalated: %q", *logs)
	}
}

func TestDatabaseFailureEscalates(t *testing.T) {
	store := twoTenants()
	store.listErr = errors.New("db down")
	s, logs := newTestSync(store, &fakeMetrics{}, today.Add(time.Hour))
	for i := 0; i < sendSyncFailuresBeforeAlarm; i++ {
		s.pass(t.Context())
	}
	if !hasLine(*logs, "FAILING for list domains") {
		t.Fatalf("no escalation: %q", *logs)
	}
}

func hasLine(logs []string, sub string) bool { return countLines(logs, sub) > 0 }

func countLines(logs []string, sub string) int {
	n := 0
	for _, l := range logs {
		if strings.Contains(l, sub) {
			n++
		}
	}
	return n
}
