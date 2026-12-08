-- +goose Up
-- The visibility a space had before its public link was turned on. Turning the link off restores
-- it; NULL restores 'restricted'.
ALTER TABLE wiki_spaces ADD COLUMN visibility_before_public TEXT
    CHECK (visibility_before_public IN ('restricted', 'org'));

-- +goose Down
ALTER TABLE wiki_spaces DROP COLUMN visibility_before_public;
