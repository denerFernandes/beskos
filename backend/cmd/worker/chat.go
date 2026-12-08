package main

import (
	"context"
	"encoding/json"
	"errors"
	"log"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/beskosorg/beskos/backend/internal/db"
	"github.com/beskosorg/beskos/backend/internal/httpapi"
)

// Chat sweeps: scheduled messages due to be posted and "remind me" reminders due to fire.

// scanScheduledMessages posts the due scheduled messages through the API server's live send path
// (httpapi.Server.SendScheduledMessage). A failure is counted across rows (law 2.8): one row
// failing is that author's problem and they are notified; every row failing is an outage.
func scanScheduledMessages(ctx context.Context, q *db.Queries, srv *httpapi.Server, streak *failStreak) {
	rows, err := q.DueScheduledMessages(ctx)
	if err != nil {
		streak.failed("query due scheduled messages", err)
		log.Printf("sched-msg: query failed: %v", err)
		return
	}
	sent := 0
	for _, sm := range rows {
		err := srv.SendScheduledMessage(ctx, sm)
		switch {
		case errors.Is(err, httpapi.ErrScheduledTaken):
			continue
		case err != nil:
			log.Printf("sched-msg: %v", err)
			streak.failed("send scheduled message", err)
			continue
		}
		streak.succeeded()
		sent++
	}
	if sent > 0 {
		log.Printf("sched-msg: processed %d scheduled message(s)", sent)
	}
}

// reminderLink opens the reminded message itself when there is one, else its conversation.
func reminderLink(channelID uuid.UUID, messageID pgtype.UUID) string {
	link := "/mail/chat/" + channelID.String()
	if messageID.Valid {
		link += "?m=" + uuid.UUID(messageID.Bytes).String()
	}
	return link
}

// scanMessageReminders fires the message reminders: bell notification + Web Push, then removes them.
func scanMessageReminders(ctx context.Context, q *db.Queries, v vapidKeys) {
	rows, err := q.DueMessageReminders(ctx)
	if err != nil {
		log.Printf("msg-remind: query failed: %v", err)
		return
	}
	for _, rm := range rows {
		body := rm.Note
		if body == "" {
			body = "Reminder about a message in #" + rm.ChannelName
		}
		link := reminderLink(rm.ChannelID, rm.MessageID)
		args, _ := json.Marshal(map[string]string{"channel": rm.ChannelName, "note": rm.Note})
		if _, nerr := q.CreateNotification(ctx, db.CreateNotificationParams{
			TenantID: rm.TenantID, UserID: rm.UserID, Kind: "chat_reminder",
			Title: "Reminder", Body: body, Link: link, MeetingID: pgtype.UUID{}, Args: args,
		}); nerr != nil {
			log.Printf("msg-remind: notify failed: %v", nerr)
			continue
		}
		messageID := ""
		if rm.MessageID.Valid {
			messageID = uuid.UUID(rm.MessageID.Bytes).String()
		}
		sendPushToUser(ctx, q, v, rm.UserID, map[string]string{
			"kind": "reminder", "title": "Reminder", "body": body, "link": link,
			"channel_name": rm.ChannelName, "channel_id": rm.ChannelID.String(), "message_id": messageID,
		})
		_ = q.PurgeMessageReminder(ctx, rm.ID)
	}
	if len(rows) > 0 {
		log.Printf("msg-remind: fired %d reminder(s)", len(rows))
	}
}
