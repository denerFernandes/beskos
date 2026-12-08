package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/beskosorg/beskos/backend/internal/db"
)

// errNoteConflict means the note changed after the copy being saved was loaded.
var errNoteConflict = errors.New("note changed since it was loaded")

// noteSave is one conditional write of a note's title and body.
type noteSave struct {
	NoteID   uuid.UUID
	TenantID uuid.UUID
	UserID   uuid.UUID // the author; recorded as updated_by
	Expected time.Time // updated_at of the copy the change was made on
	Title    string
	Body     json.RawMessage
	// NotifyAuthor also pushes a meeting note's live update to the author's own sessions. Set for
	// writes that did not come from the author's open editor (the assistant).
	NotifyAuthor bool
}

// saveNoteIfCurrent writes the note only when it still carries the expected updated_at, and then
// publishes the live update of a meeting note. It returns errNoteConflict when the note changed.
// Used by the PATCH handler and by the assistant, so both writes follow the same rules.
func (s *Server) saveNoteIfCurrent(ctx context.Context, in noteSave) (db.Note, error) {
	body := blocksOrEmpty(in.Body)
	n, err := s.q.UpdateNoteIfCurrent(ctx, db.UpdateNoteIfCurrentParams{
		NoteID: in.NoteID, TenantID: in.TenantID, ExpectedUpdatedAt: in.Expected,
		Title: strings.TrimSpace(in.Title), BodyJson: body, BodyText: noteText(body),
		UpdatedBy: pgtype.UUID{Bytes: in.UserID, Valid: true},
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return db.Note{}, errNoteConflict
	}
	if err != nil {
		return db.Note{}, err
	}
	author := in.UserID
	if in.NotifyAuthor {
		author = uuid.Nil
	}
	s.publishMeetingNote(ctx, n, author)
	return n, nil
}
