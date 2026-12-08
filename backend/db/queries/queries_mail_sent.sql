-- Send metering and the daily sending limit.

-- name: IncrementMailSent :exec
INSERT INTO tenant_mail_sent (tenant_id, day, sent)
VALUES (@tenant_id, current_date, @n)
ON CONFLICT (tenant_id, day) DO UPDATE SET sent = tenant_mail_sent.sent + EXCLUDED.sent;

-- name: MailSentToday :one
SELECT COALESCE((SELECT sent FROM tenant_mail_sent
    WHERE tenant_id = @tenant_id AND day = current_date), 0)::int;

-- name: TenantDailySendLimit :one
-- The plan's limit straight from the DB (for the worker, which has no catalog cache). 0 = no cap.
SELECT COALESCE(p.max_daily_send, 0)::int
FROM tenants t LEFT JOIN plans p ON p.key = t.plan
WHERE t.id = @tenant_id;

-- name: MailSentDay :one
-- The day tenant_mail_sent counts in: the database's current_date, the same one IncrementMailSent
-- and MailSentToday use.
SELECT current_date::date;

-- name: RaiseMailSent :execrows
-- Raises the tenant's counter for @day to at least @sent; never lowers it, never adds. Idempotent,
-- so a pass that repeats changes nothing. The WHERE on current_date makes it a no-op once the day
-- has turned: a figure measured for yesterday must not land in today's row.
INSERT INTO tenant_mail_sent (tenant_id, day, sent)
SELECT @tenant_id::uuid, @day::date, @sent::int
WHERE @day::date = current_date
ON CONFLICT (tenant_id, day) DO UPDATE SET sent = EXCLUDED.sent
WHERE tenant_mail_sent.sent < EXCLUDED.sent;
