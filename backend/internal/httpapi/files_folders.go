package httpapi

import (
	"context"
	"net/http"

	"github.com/beskosorg/beskos/backend/internal/db"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
)

// --- Folders ---

type folderReq struct {
	Name     string `json:"name"`
	ParentID string `json:"parent_id"`
}

func (s *Server) handleCreateFolder(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	var req folderReq
	if !decode(w, r, &req) {
		return
	}
	if req.Name == "" {
		writeErr(w, http.StatusBadRequest, "storage.folder_name_required")
		return
	}
	parent, ok := s.ownedFolder(r.Context(), mu, req.ParentID)
	if !ok {
		writeErr(w, http.StatusNotFound, "storage.not_found")
		return
	}
	f, err := s.q.CreateFolder(r.Context(), db.CreateFolderParams{TenantID: mu.TenantID, OwnerUserID: mu.ID, ParentID: parent, Name: req.Name})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "storage.folder_failed")
		return
	}
	writeJSON(w, http.StatusCreated, f)
}

func (s *Server) handleRenameFolder(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "storage.invalid_id")
		return
	}
	var req folderReq
	if !decode(w, r, &req) || req.Name == "" {
		writeErr(w, http.StatusBadRequest, "storage.folder_name_required")
		return
	}
	f, err := s.q.RenameFolder(r.Context(), db.RenameFolderParams{ID: id, OwnerUserID: mu.ID, Name: req.Name})
	if err != nil {
		writeErr(w, http.StatusNotFound, "storage.not_found")
		return
	}
	writeJSON(w, http.StatusOK, f)
}

type moveFolderReq struct {
	ParentID *string `json:"parent_id"` // null/"" = root
}

// handleMoveFolder changes a folder's parent. Blocks cycles: won't allow moving into itself or
// into a descendant (otherwise the subtree disappears from navigation and becomes a loop in the DB).
func (s *Server) handleMoveFolder(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "storage.invalid_id")
		return
	}
	var req moveFolderReq
	if !decode(w, r, &req) {
		return
	}
	var parent pgtype.UUID
	if req.ParentID != nil && *req.ParentID != "" {
		pid, err := uuid.Parse(*req.ParentID)
		if err != nil {
			writeErr(w, http.StatusBadRequest, "storage.invalid_id")
			return
		}
		if pid == id {
			writeErr(w, http.StatusBadRequest, "storage.folder_cycle")
			return
		}
		// Walks up from the proposed parent to the root; if it crosses the folder itself, it's a
		// descendant -> cycle.
		cur := pgtype.UUID{Bytes: pid, Valid: true}
		for cur.Valid {
			f, err := s.q.GetFolder(r.Context(), db.GetFolderParams{ID: cur.Bytes, OwnerUserID: mu.ID})
			if err != nil {
				writeErr(w, http.StatusNotFound, "storage.not_found")
				return
			}
			if f.ID == id {
				writeErr(w, http.StatusBadRequest, "storage.folder_cycle")
				return
			}
			cur = f.ParentID
		}
		parent = pgtype.UUID{Bytes: pid, Valid: true}
	}
	f, err := s.q.MoveFolder(r.Context(), db.MoveFolderParams{ID: id, OwnerUserID: mu.ID, ParentID: parent})
	if err != nil {
		writeErr(w, http.StatusNotFound, "storage.not_found")
		return
	}
	writeJSON(w, http.StatusOK, f)
}

// handleDeleteFolder deletes a folder and its whole subtree. Every file inside goes to the trash
// first (restorable, back in the root), so deleting a folder never leaves its files scattered in
// the root nor removes them for good.
func (s *Server) handleDeleteFolder(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "storage.invalid_id")
		return
	}
	if _, err := s.q.GetFolder(r.Context(), db.GetFolderParams{ID: id, OwnerUserID: mu.ID}); err != nil {
		writeErr(w, http.StatusNotFound, "storage.not_found")
		return
	}
	all, err := s.q.ListAllFoldersByOwner(r.Context(), mu.ID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "storage.folder_failed")
		return
	}
	trashed, err := s.q.TrashFilesInFolders(r.Context(), db.TrashFilesInFoldersParams{
		OwnerUserID: ownerPg(mu), FolderIds: folderSubtree(all, id),
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "storage.folder_failed")
		return
	}
	if err := s.q.DeleteFolder(r.Context(), db.DeleteFolderParams{ID: id, OwnerUserID: mu.ID}); err != nil {
		writeErr(w, http.StatusInternalServerError, "storage.folder_failed")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"status": "deleted", "trashed_files": trashed})
}

// folderSubtree returns root and the ids of every folder below it.
func folderSubtree(all []db.StorageFolder, root uuid.UUID) []uuid.UUID {
	children := map[uuid.UUID][]uuid.UUID{}
	for _, fo := range all {
		if fo.ParentID.Valid {
			p := uuid.UUID(fo.ParentID.Bytes)
			children[p] = append(children[p], fo.ID)
		}
	}
	out := []uuid.UUID{root}
	seen := map[uuid.UUID]bool{root: true}
	for i := 0; i < len(out); i++ {
		for _, c := range children[out[i]] {
			if !seen[c] {
				seen[c] = true
				out = append(out, c)
			}
		}
	}
	return out
}

// ownedFolder resolves an optional destination folder id ("" = root). ok is false when the id is
// malformed or the folder is not the caller's own.
func (s *Server) ownedFolder(ctx context.Context, mu db.MailUser, raw string) (pgtype.UUID, bool) {
	if raw == "" {
		return pgtype.UUID{}, true
	}
	id, err := uuid.Parse(raw)
	if err != nil {
		return pgtype.UUID{}, false
	}
	if _, err := s.q.GetFolder(ctx, db.GetFolderParams{ID: id, OwnerUserID: mu.ID}); err != nil {
		return pgtype.UUID{}, false
	}
	return pgtype.UUID{Bytes: id, Valid: true}, true
}
