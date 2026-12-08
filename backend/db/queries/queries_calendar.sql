-- Calendar: invitee diffing and access checks.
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
