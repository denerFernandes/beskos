package httpapi

import (
	"context"
	"errors"
	"fmt"

	"github.com/google/uuid"

	"github.com/beskosorg/beskos/backend/internal/db"
)

var (
	errFileNotFound = errors.New("file not found")
	errFileNoAccess = errors.New("no access to file")
)

// driveReadableFile is the single "can this user read this Drive file" check. It loads the file in
// the user's tenant and grants access to the owner, or to a member the file was shared with
// directly or through the organization share. A file in the trash is reachable by its owner only.
// canWrite reports owner or editor access.
//
// Errors: errFileNotFound (no such file in the tenant, or trashed and not the owner),
// errFileNoAccess (the file exists but is not shared with the user), or a database error.
func (s *Server) driveReadableFile(ctx context.Context, mu db.MailUser, id uuid.UUID) (db.StorageFile, bool, error) {
	f, err := s.q.GetStorageFileInTenant(ctx, db.GetStorageFileInTenantParams{ID: id, TenantID: mu.TenantID})
	if err != nil {
		return db.StorageFile{}, false, errFileNotFound
	}
	canRead, canWrite, err := s.fileAccess(ctx, f, mu.ID, mu.Email)
	if err != nil {
		return db.StorageFile{}, false, err
	}
	if !canRead {
		if f.DeletedAt.Valid {
			return db.StorageFile{}, false, errFileNotFound
		}
		return db.StorageFile{}, false, errFileNoAccess
	}
	return f, canWrite, nil
}

// fileAccess computes a user's current access to a loaded file (see driveReadableFile).
func (s *Server) fileAccess(ctx context.Context, f db.StorageFile, userID uuid.UUID, email string) (canRead, canWrite bool, err error) {
	if userID != uuid.Nil && f.OwnerUserID.Valid && f.OwnerUserID.Bytes == userID {
		return true, true, nil
	}
	if f.DeletedAt.Valid || userID == uuid.Nil || email == "" {
		return false, false, nil
	}
	shares, err := s.q.ListSharesByFile(ctx, db.ListSharesByFileParams{FileID: f.ID, TenantID: f.TenantID})
	if err != nil {
		return false, false, fmt.Errorf("list shares of %s: %w", f.ID, err)
	}
	canWrite, canRead = shareAccess(shares, email)
	return canRead, canWrite, nil
}
