-- +goose Up
-- Whether the person still has to choose their own password before using the app.
--
-- Set when an administrator creates an account with a password the administrator chose, or resets
-- another person's password. Cleared when the person sets their own: the forced first-access change,
-- the self-service change in the profile, or the public reset link. Invites and the public reset
-- never set it, because the person already chose the password there. Existing rows stay false.
ALTER TABLE mail_users ADD COLUMN must_change_password BOOLEAN NOT NULL DEFAULT false;

-- +goose Down
ALTER TABLE mail_users DROP COLUMN IF EXISTS must_change_password;
