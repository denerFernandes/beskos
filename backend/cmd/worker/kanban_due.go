package main

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/beskosorg/beskos/backend/internal/db"
)

// dueStreak counts consecutive failed notifications of the due-date scan across passes, so an
// outage (every insert failing) is reported instead of repeating one log line per card forever.
var dueStreak = newFailStreak("due-scan")

// dueKind is the notification kind of a card coming due ("task_due_soon") or already overdue
// ("task_overdue"). Dates are 'YYYY-MM-DD', so string comparison is chronological.
func dueKind(due, today string) string {
	if due < today {
		return "task_overdue"
	}
	return "task_due_soon"
}

// scanDueCards notifies the assignee of live cards coming due (by tomorrow) or already overdue,
// once per deadline value (due_notified_for). Archived cards and cards of archived boards are
// skipped by the query.
func scanDueCards(ctx context.Context, q *db.Queries) {
	now := time.Now()
	today := now.Format("2006-01-02")
	limit := now.AddDate(0, 0, 1).Format("2006-01-02") // includes what's due by tomorrow
	cards, err := q.CardsDueForNotify(ctx, limit)
	if err != nil {
		dueStreak.failed("query", err)
		return
	}
	if len(cards) == 0 {
		dueStreak.succeeded()
	}
	sent := 0
	for _, c := range cards {
		kind := dueKind(c.Due, today)
		title := "Due soon"
		if kind == "task_overdue" {
			title = "Overdue"
		}
		args, _ := json.Marshal(map[string]string{"card": c.Title, "due": c.Due})
		if _, err := q.CreateNotification(ctx, db.CreateNotificationParams{
			TenantID: c.TenantID, UserID: c.AssigneeID.Bytes, Kind: kind,
			Title: title, Body: c.Due, Link: fmt.Sprintf("/mail/kanban/%s/%s", c.BoardID, c.ID),
			MeetingID: pgtype.UUID{}, Args: args,
		}); err != nil {
			dueStreak.failed("notify card "+c.ID.String(), err)
			continue
		}
		if err := q.MarkCardDueNotified(ctx, c.ID); err != nil {
			// The notification exists; without the mark it repeats every minute, so it counts.
			dueStreak.failed("mark card "+c.ID.String(), err)
			continue
		}
		dueStreak.succeeded()
		sent++
	}
	if sent > 0 {
		log.Printf("due-scan: notified %d card(s)", sent)
	}
}
