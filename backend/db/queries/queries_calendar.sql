-- Calendar: invitee diffing, access checks, busy time, reminders and the linked meeting.
--
-- Every query filters tenant_id (law 5.1).

-- name: DeleteEventInvite :exec
-- Removes one invitee from an event, leaving the others (and their RSVP) untouched.
DELETE FROM event_invites WHERE event_id = $1 AND tenant_id = $2 AND user_id = $3;

-- name: IsEventInvitee :one
-- Reports whether the user is invited to the event within the tenant.
SELECT EXISTS (
  SELECT 1 FROM event_invites WHERE event_id = $1 AND tenant_id = $2 AND user_id = $3
)::bool AS invited;

-- name: ListBusyEvents :many
-- The user's live events that may occupy time in [from_ts, to_ts): their own and those they
-- accepted. One-off events overlap the range; recurring masters start before its end and have
-- not finished before its start (the caller expands them). All-day events only when asked.
SELECT e.* FROM events e
WHERE e.tenant_id = @tenant_id AND e.deleted_at IS NULL
  AND (@include_all_day::bool OR e.all_day = false)
  AND (e.owner_user_id = @user_id::uuid OR EXISTS (
        SELECT 1 FROM event_invites i
        WHERE i.event_id = e.id AND i.tenant_id = e.tenant_id AND i.user_id = @user_id::uuid AND i.status = 'accepted'))
  AND e.starts_at < @to_ts
  AND (e.ends_at > @from_ts OR (e.recur <> '' AND (e.recur_until IS NULL OR e.recur_until >= @from_ts)))
ORDER BY e.starts_at;

-- name: ListEventReminderCandidates :many
-- Live events whose reminder may be due now: one-off events that have not started and whose
-- reminder moment (or creation, when created after that moment) falls in the last 15 minutes,
-- and recurring series that have begun and not ended. The worker computes the occurrence, applies
-- the same window to it and skips the ones already sent. `reminded` marks one-off events reminded
-- before per-occurrence records existed. One-off events come first so series never crowd them out.
SELECT id, tenant_id, owner_user_id, title, starts_at, ends_at, remind_minutes, recur, recur_until, created_at
FROM events
WHERE remind_minutes > 0 AND deleted_at IS NULL AND owner_user_id IS NOT NULL
  AND starts_at - make_interval(mins => remind_minutes) <= now()
  AND ((recur = '' AND starts_at > now() AND NOT reminded
        AND GREATEST(starts_at - make_interval(mins => remind_minutes), created_at) > now() - interval '15 minutes')
       OR (recur <> '' AND (recur_until IS NULL OR recur_until > now())))
ORDER BY (recur <> ''), starts_at
LIMIT 2000;

-- name: ListEventReminderRecipients :many
-- Who is reminded of an event: the owner and every invitee who has not declined.
SELECT u.id, u.language FROM mail_users u
WHERE u.tenant_id = @tenant_id
  AND (u.id = (SELECT e.owner_user_id FROM events e WHERE e.id = @event_id AND e.tenant_id = @tenant_id)
       OR u.id IN (SELECT i.user_id FROM event_invites i
                   WHERE i.event_id = @event_id AND i.tenant_id = @tenant_id AND i.status <> 'declined'));

-- name: ClaimEventReminder :execrows
-- Records that a recipient was reminded of one occurrence; 0 rows means it was already sent.
INSERT INTO event_reminder_sends (event_id, tenant_id, user_id, occurs_at)
VALUES ($1, $2, $3, $4)
ON CONFLICT (event_id, user_id, occurs_at) DO NOTHING;

-- name: PurgeEventReminderSends :exec
-- Drops reminder records of occurrences long past (they can no longer be due again).
DELETE FROM event_reminder_sends WHERE occurs_at < now() - interval '30 days';

-- name: ImportedEventExists :one
-- Reports whether the user already has a live event with this title and these times (used to
-- skip duplicates when the same calendar file is imported again).
SELECT EXISTS (
  SELECT 1 FROM events
  WHERE owner_user_id = @owner_user_id::uuid AND tenant_id = @tenant_id AND deleted_at IS NULL
    AND title = @title AND starts_at = @starts_at AND ends_at = @ends_at
)::bool AS found;

-- name: SyncEventMeetingTimes :exec
-- Moves the meeting linked to an event to the event's new times (scheduled meetings only).
UPDATE meetings SET scheduled_start = @starts_at, scheduled_end = @ends_at, title = @title
WHERE event_id = @event_id AND tenant_id = @tenant_id AND status = 'scheduled';

-- name: CancelEventMeetings :exec
-- Cancels the scheduled meetings linked to a deleted event.
UPDATE meetings SET status = 'canceled'
WHERE event_id = $1 AND tenant_id = $2 AND status = 'scheduled';

-- name: ReopenEventMeetings :exec
-- Undoes CancelEventMeetings when the event is restored.
UPDATE meetings SET status = 'scheduled'
WHERE event_id = $1 AND tenant_id = $2 AND status = 'canceled' AND actual_start IS NULL;
