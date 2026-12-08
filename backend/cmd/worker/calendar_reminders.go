package main

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net/url"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/beskosorg/beskos/backend/internal/db"
	"github.com/beskosorg/beskos/backend/internal/notify"
	"github.com/beskosorg/beskos/backend/internal/recurrence"
)

// Calendar reminders. Every minute the worker finds the events whose reminder moment has come,
// works out which occurrence it is for (recurring series are reminded at every occurrence), and
// reminds the owner and every invitee who has not declined: bell entry + Web Push. Each
// (event, recipient, occurrence) is recorded, so a reminder is sent once.

// reminderStreak escalates a reminder scan that keeps failing (law 2.8).
var reminderStreak = newFailStreak("reminder-scan")

// reminderWindow is how late a reminder may still go out: a few scan intervals of slack. A
// reminder whose moment passed longer ago is dropped, so a worker restart (or the first run of
// a new reminder rule) never sends a burst for moments long gone.
const reminderWindow = 15 * time.Minute

// dueOccurrence returns the start of the occurrence whose reminder is due at `now`: it has not
// started yet and its reminder moment (start minus lead, or the event's creation when that came
// later) falls within the last reminderWindow.
func dueOccurrence(e db.ListEventReminderCandidatesRow, now time.Time) (time.Time, bool) {
	lead := time.Duration(e.RemindMinutes) * time.Minute
	due := func(occ time.Time) bool {
		moment := occ.Add(-lead)
		if e.CreatedAt.After(moment) {
			moment = e.CreatedAt
		}
		return occ.After(now) && !moment.After(now) && moment.After(now.Add(-reminderWindow))
	}
	if e.Recur == "" {
		return e.StartsAt, due(e.StartsAt)
	}
	var until time.Time
	if e.RecurUntil.Valid {
		until = e.RecurUntil.Time
	}
	// Occurrences starting in (now, now+lead] have their reminder moment in the past.
	for _, occ := range recurrence.Starts(e.StartsAt, 0, e.Recur, until, now, now.Add(lead).Add(time.Second)) {
		if due(occ) {
			return occ, true
		}
	}
	return time.Time{}, false
}

// reminderLinkFor opens the event in the calendar at the occurrence's date.
func reminderLinkFor(eventID uuid.UUID, occ time.Time) string {
	return "/mail/cal/" + eventID.String() + "?d=" + url.QueryEscape(occ.UTC().Format(time.RFC3339))
}

func scanReminders(ctx context.Context, q *db.Queries, v vapidKeys) {
	rows, err := q.ListEventReminderCandidates(ctx)
	if err != nil {
		reminderStreak.failed("query", err)
		return
	}
	now := time.Now()
	fired, failures := 0, 0
	var lastErr error
	for _, e := range rows {
		occ, ok := dueOccurrence(e, now)
		if !ok {
			continue
		}
		n, err := remindOccurrence(ctx, q, v, e, occ, now)
		fired += n
		if err != nil {
			failures++
			lastErr = err
			log.Printf("reminder-scan: event %s: %v", e.ID, err)
		}
	}
	if failures > 0 {
		reminderStreak.failed(fmt.Sprintf("%d event(s) failed", failures), lastErr)
	} else {
		reminderStreak.succeeded()
	}
	if fired > 0 {
		log.Printf("reminder-scan: fired %d reminder(s)", fired)
	}
	if err := q.PurgeEventReminderSends(ctx); err != nil {
		log.Printf("reminder-scan: purge failed: %v", err)
	}
}

// remindOccurrence reminds every recipient of one occurrence that was not reminded yet. Returns
// how many reminders were sent.
func remindOccurrence(ctx context.Context, q *db.Queries, v vapidKeys, e db.ListEventReminderCandidatesRow, occ, now time.Time) (int, error) {
	recipients, err := q.ListEventReminderRecipients(ctx, db.ListEventReminderRecipientsParams{TenantID: e.TenantID, EventID: e.ID})
	if err != nil {
		return 0, fmt.Errorf("recipients: %w", err)
	}
	when := occ.UTC().Format(time.RFC3339)
	args, _ := json.Marshal(map[string]string{"title": e.Title, "when": when})
	link := reminderLinkFor(e.ID, occ)
	minutes := int(occ.Sub(now).Round(time.Minute) / time.Minute)
	sent := 0
	for _, u := range recipients {
		claimed, err := q.ClaimEventReminder(ctx, db.ClaimEventReminderParams{EventID: e.ID, TenantID: e.TenantID, UserID: u.ID, OccursAt: occ})
		if err != nil {
			return sent, fmt.Errorf("claim: %w", err)
		}
		if claimed == 0 {
			continue // already reminded of this occurrence
		}
		title, body := notify.EventReminder(u.Language, e.Title, minutes)
		if _, err := q.CreateNotification(ctx, db.CreateNotificationParams{
			TenantID: e.TenantID, UserID: u.ID, Kind: "event_reminder",
			Title: title, Body: body, Link: link, MeetingID: pgtype.UUID{}, Args: args,
		}); err != nil {
			return sent, fmt.Errorf("notify: %w", err)
		}
		sendPushToUser(ctx, q, v, u.ID, map[string]string{"kind": "event_reminder", "title": title, "body": body, "link": link})
		sent++
	}
	return sent, nil
}
