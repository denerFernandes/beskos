package main

import (
	"context"
	"fmt"
	"log"
	"sort"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/beskosorg/beskos/backend/internal/db"
	"github.com/beskosorg/beskos/backend/internal/ses"
)

// Send-counter sync: makes mail the server sends on its own count toward the plan's daily limit.
//
// The daily limit reads tenant_mail_sent, which only the paths we control increment (the JMAP
// proxy, the outbox worker, the assistant). Mail Stalwart sends by itself never passes through
// them: Sieve redirects, vacation replies, and SMTP submission from external clients. All outbound
// mail leaves through SES, and each tenant domain's identity has its own configuration set, so SES
// does see it. Every pass this job reads today's VDM SEND figure per configuration set, sums it
// per tenant, and RAISES the tenant's counter to at least that sum. It is max(ours, SES), never a
// sum: the mail our own paths already counted is in the SES figure too.
//
// WHAT THIS DOES NOT DO. It does not stop anything. Once the counter is past the limit, the paths
// we control refuse to send; mail the server sends on its own keeps leaving, because nothing of
// ours sits on that path. There is deliberately no hard stop (pausing the configuration set) here.
//
// WHAT THE FIGURE MISSES (internal/ses/sent.go). VDM does not count messages with more than one
// recipient at all, so a multi-recipient message the server relays adds nothing. Because the
// counter only ever goes up to the SES figure, the worst case is undercounting SES-only mail, never
// overcounting ours. The figure also lags by minutes; a late data point is picked up next pass.

const (
	// Three failing passes is three hours at the default interval: a one-off SES hiccup stays
	// quiet, a broken read is caught the same working day (the reputation sentinel's reasoning).
	sendSyncFailuresBeforeAlarm = 3
	// How long a configuration set found missing is trusted to stay missing before asking again.
	sendSyncMissingRecheck = 24 * time.Hour
	sendSyncPassTimeout    = 10 * time.Minute
)

// sendMetrics is what the job needs from SES; *ses.Client implements it, and so does the tests'
// fake.
type sendMetrics interface {
	SentByConfigSet(ctx context.Context, sets []string, from, until time.Time) (map[string]int64, map[string]error)
	ConfigurationSetExists(ctx context.Context, name string) (bool, error)
}

// startSendSync starts the job. Without SES there is nothing to read: it says so once and stops.
func startSendSync(q *db.Queries, relay *ses.Client, interval time.Duration) {
	if relay == nil {
		log.Printf("send-sync disabled (SES off): mail the server sends on its own does not count toward the daily limit")
		return
	}
	s := newSendSync(q, relay)
	go func() {
		time.Sleep(3 * time.Minute) // lets startup breathe, off the reputation sentinel's beat
		for {
			ctx, cancel := context.WithTimeout(context.Background(), sendSyncPassTimeout)
			s.pass(ctx)
			cancel()
			time.Sleep(interval)
		}
	}()
	log.Printf("send-sync started (every %s, raises each tenant's daily send counter to the SES figure)", interval)
}

type sendSync struct {
	q    *db.Queries
	ses  sendMetrics
	now  func() time.Time
	logf func(format string, args ...any)

	exists       map[string]bool      // configuration set -> exists, as last looked up
	checkedAt    map[string]time.Time // when a missing set was last looked up
	failures     map[string]int       // consecutive failed passes per tenant ID, plus "pass"
	skippedDayDB pgtype.Date          // the DB day last reported as out of step with UTC
}

func newSendSync(q *db.Queries, m sendMetrics) *sendSync {
	return &sendSync{
		q: q, ses: m, now: time.Now, logf: log.Printf,
		exists: map[string]bool{}, checkedAt: map[string]time.Time{}, failures: map[string]int{},
	}
}

// sesDayWindow is the SES interval that matches the counter's day: that date's UTC midnight to the
// next one. SES only answers for whole UTC days, and the counter's day is the database's
// current_date, which is UTC in our deployment (pass refuses to run when they differ).
func sesDayWindow(day time.Time) (from, until time.Time) {
	from = time.Date(day.Year(), day.Month(), day.Day(), 0, 0, 0, 0, time.UTC)
	return from, from.AddDate(0, 0, 1)
}

// tenantConfigSets groups the configuration-set names by tenant, one per domain, deduplicated and
// sorted so passes are reproducible.
func tenantConfigSets(domains []db.Domain) map[uuid.UUID][]string {
	seen := map[string]bool{}
	out := map[uuid.UUID][]string{}
	for _, d := range domains {
		name := ses.TenantName(d.Domain)
		if name == "" || seen[name] {
			continue
		}
		seen[name] = true
		out[d.TenantID] = append(out[d.TenantID], name)
	}
	for _, sets := range out {
		sort.Strings(sets)
	}
	return out
}

// tenantTotal adds a tenant's sets' figures. A set that could not be read leaves the total a lower
// bound, which is still safe to raise the counter to; failed says the pass was not complete.
func tenantTotal(sets []string, sent map[string]int64, readErr map[string]error) (total int64, failed error) {
	for _, s := range sets {
		if err := readErr[s]; err != nil {
			failed = err
			continue
		}
		total += sent[s]
	}
	return total, failed
}

// pass runs one sync. It returns how many tenant counters it raised (for the tests and the log).
func (s *sendSync) pass(ctx context.Context) int {
	day, err := s.q.MailSentDay(ctx)
	if err != nil {
		s.report("pass", "read the database day", err)
		return 0
	}
	utc := s.now().UTC()
	if !day.Valid || day.Time.Format(time.DateOnly) != utc.Format(time.DateOnly) {
		// Either the day turned between the two clocks (it resolves next pass), or the database
		// does not run in UTC, and then every SES day would land on the wrong counter row.
		if day != s.skippedDayDB {
			s.logf("send-sync: SKIPPING pass -- database day %s is not the UTC day %s; the SES figure "+
				"is per UTC day. If this repeats every pass, the database time zone is not UTC.",
				day.Time.Format(time.DateOnly), utc.Format(time.DateOnly))
			s.skippedDayDB = day
		}
		return 0
	}
	domains, err := s.q.ListAllDomains(ctx)
	if err != nil {
		s.report("pass", "list domains", err)
		return 0
	}
	s.report("pass", "", nil)

	byTenant := tenantConfigSets(domains)
	readErr := map[string]error{}
	var measured []string
	for _, sets := range byTenant {
		for _, set := range sets {
			ok, err := s.configSetExists(ctx, set)
			switch {
			case err != nil:
				readErr[set] = err
			case ok:
				measured = append(measured, set)
			}
		}
	}
	sort.Strings(measured)

	from, until := sesDayWindow(day.Time)
	sent := map[string]int64{}
	if len(measured) > 0 {
		var failed map[string]error
		sent, failed = s.ses.SentByConfigSet(ctx, measured, from, until)
		for set, err := range failed {
			readErr[set] = err
		}
	}

	raised := 0
	for tenant, sets := range byTenant {
		total, failed := tenantTotal(sets, sent, readErr)
		if total > 0 {
			n, err := s.q.RaiseMailSent(ctx, db.RaiseMailSentParams{
				TenantID: tenant, Day: day, Sent: int32(min(total, int64(1<<31-1))),
			})
			if err != nil {
				failed = fmt.Errorf("raise counter: %w", err)
			} else if n > 0 {
				raised++
			}
		}
		s.report(tenant.String(), "tenant "+tenant.String(), failed)
	}
	s.prune(byTenant)
	if raised > 0 {
		s.logf("send-sync: raised %d tenant counter(s) to the SES figure for %s", raised, day.Time.Format(time.DateOnly))
	}
	return raised
}

// configSetExists caches the lookup. A set that exists stays known; a missing one is logged the
// first time (law 2.9: name what is not being measured) and looked up again once a day, since a
// later provisioning run or `ses-tenants -create` can add it.
func (s *sendSync) configSetExists(ctx context.Context, set string) (bool, error) {
	if s.exists[set] {
		return true, nil
	}
	if at, ok := s.checkedAt[set]; ok && s.now().Sub(at) < sendSyncMissingRecheck {
		return false, nil
	}
	ok, err := s.ses.ConfigurationSetExists(ctx, set)
	if err != nil {
		return false, err
	}
	_, seenMissing := s.checkedAt[set]
	switch {
	case ok && seenMissing:
		s.logf("send-sync: configuration set %s now exists; its sends count from this pass", set)
		delete(s.checkedAt, set)
	case !ok && !seenMissing:
		s.logf("send-sync: configuration set %s does not exist -- that domain's mail is not measured "+
			"and the server's own sends from it do not count toward the daily limit (create it with ses-tenants -create)", set)
	}
	if !ok {
		s.checkedAt[set] = s.now()
	}
	s.exists[set] = ok
	return ok, nil
}

// report folds one result into the consecutive-failure count for key (law 2.8): quiet below the
// threshold, loud at it, a reminder every six passes after, and the recovery announced.
func (s *sendSync) report(key, what string, err error) {
	was := s.failures[key]
	if err == nil {
		if was >= sendSyncFailuresBeforeAlarm {
			s.logf("send-sync: %s RECOVERED after %d failed passes", key, was)
		}
		delete(s.failures, key)
		return
	}
	n := was + 1
	s.failures[key] = n
	switch {
	case n == sendSyncFailuresBeforeAlarm:
		s.logf("send-sync: FAILING for %s, %d passes in a row: %v -- its daily send counter is not "+
			"following SES, so mail the server sends on its own is not counted toward the limit", what, n, err)
	case n > sendSyncFailuresBeforeAlarm && n%6 == 0:
		s.logf("send-sync: %s still failing after %d passes: %v", what, n, err)
	case n < sendSyncFailuresBeforeAlarm:
		s.logf("send-sync: %s: %v", what, err)
	}
}

// prune forgets the failure counts of tenants that no longer have domains.
func (s *sendSync) prune(byTenant map[uuid.UUID][]string) {
	for key := range s.failures {
		if key == "pass" {
			continue
		}
		if id, err := uuid.Parse(key); err == nil {
			if _, ok := byTenant[id]; !ok {
				delete(s.failures, key)
			}
		}
	}
}
