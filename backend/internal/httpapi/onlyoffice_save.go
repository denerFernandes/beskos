package httpapi

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/beskosorg/beskos/backend/internal/db"
)

// saveFetchTimeout bounds the download of an edited file from the Document Server. Large
// spreadsheets and presentations take longer than a small document.
const saveFetchTimeout = 5 * time.Minute

// saveFailuresBeforeAlarm is how many consecutive failed saves turn the log line into an alarm.
const saveFailuresBeforeAlarm = 3

// docAccess is what an editor session may still do with the file right now.
type docAccess struct {
	read, write, download bool
}

// docLiveAccess re-evaluates a doc token against the current state: an anonymous token needs the
// public link to still exist, a user token needs the user to still own the file or hold a share.
// Write also requires the token itself to have been issued for writing.
func (s *Server) docLiveAccess(ctx context.Context, cl docClaims, f db.StorageFile) docAccess {
	if cl.UserID == uuid.Nil {
		if f.DeletedAt.Valid {
			return docAccess{}
		}
		link, err := s.q.GetFileLinkByFile(ctx, f.ID)
		if err != nil || link.TenantID != f.TenantID {
			return docAccess{}
		}
		return docAccess{read: true, write: cl.CanWrite && link.Permission == "edit", download: link.AllowDownload}
	}
	mu, err := s.q.GetMailUserInTenant(ctx, db.GetMailUserInTenantParams{ID: cl.UserID, TenantID: cl.TenantID})
	if err != nil {
		return docAccess{}
	}
	canRead, canWrite, err := s.fileAccess(ctx, f, mu.ID, mu.Email)
	if err != nil || !canRead {
		return docAccess{}
	}
	return docAccess{read: true, write: cl.CanWrite && canWrite, download: true}
}

// ooCallback holds the fields of a Document Server callback, read from its signed JWT.
type ooCallback struct {
	Status int    // 2/6 = ready to save; 3/7 = the DS failed to save
	URL    string // where to download the edited file from
	Key    string // document key of the session
}

// callbackFromClaims reads the callback fields from the verified JWT claims. ok is false when the
// claims are not a callback (for example an editor config token).
func callbackFromClaims(claims map[string]any) (ooCallback, bool) {
	status, ok := claims["status"].(float64)
	if !ok {
		return ooCallback{}, false
	}
	key, _ := claims["key"].(string)
	u, _ := claims["url"].(string)
	return ooCallback{Status: int(status), URL: u, Key: key}, key != ""
}

// handleDocCallback: the Document Server notifies that the document was saved; we fetch the
// edited file and write it as a NEW version. Every field is taken from the body JWT, which only
// the Document Server can sign with a callback payload; the unsigned body fields are ignored.
func (s *Server) handleDocCallback(w http.ResponseWriter, r *http.Request) {
	cl, f, ok := s.docAuth(w, r)
	if !ok {
		return
	}
	var body struct {
		Token string `json:"token"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&body); err != nil {
		writeJSON(w, http.StatusOK, map[string]int{"error": 1})
		return
	}
	claims, valid := s.office.dsClaims(body.Token)
	if !valid {
		w.WriteHeader(http.StatusForbidden)
		return
	}
	cb, isCallback := callbackFromClaims(claims)
	if !isCallback {
		w.WriteHeader(http.StatusForbidden)
		return
	}
	baseVersion := docKeyVersion(f.ID, f.Version, cb.Key)
	if baseVersion == 0 {
		log.Printf("onlyoffice callback refused: key %q does not belong to file %s", cb.Key, f.ID)
		w.WriteHeader(http.StatusForbidden)
		return
	}
	switch cb.Status {
	case 3, 7:
		s.office.noteSaveResult(f.ID, fmt.Errorf("document server reported status %d", cb.Status))
	case 2, 6:
		s.handleDocSave(w, r, cl, f, cb, baseVersion)
		return
	}
	writeJSON(w, http.StatusOK, map[string]int{"error": 0})
}

// handleDocSave stores the edited file when the session may still write.
func (s *Server) handleDocSave(w http.ResponseWriter, r *http.Request, cl docClaims, f db.StorageFile, cb ooCallback, baseVersion int32) {
	if !s.docLiveAccess(r.Context(), cl, f).write {
		if cl.CanWrite {
			log.Printf("onlyoffice save refused: write access to file %s was revoked during the session", f.ID)
		}
		writeJSON(w, http.StatusOK, map[string]int{"error": 0})
		return
	}
	if cb.URL == "" {
		writeJSON(w, http.StatusOK, map[string]int{"error": 0})
		return
	}
	if baseVersion != f.Version {
		log.Printf("onlyoffice save of file %s started from version %d, current is %d: "+
			"the current version stays in the history", f.ID, baseVersion, f.Version)
	}
	err := s.saveEditedFile(r, f, cb.URL)
	s.office.noteSaveResult(f.ID, err)
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]int{"error": 1})
		return
	}
	writeJSON(w, http.StatusOK, map[string]int{"error": 0})
}

// noteSaveResult logs a save outcome and escalates after consecutive failures, then announces
// the recovery.
func (o *onlyoffice) noteSaveResult(fileID fmt.Stringer, err error) {
	if err == nil {
		if n := o.saveFailures.Swap(0); n >= saveFailuresBeforeAlarm {
			log.Printf("onlyoffice save: RECOVERED after %d consecutive failures (file=%s)", n, fileID)
		}
		log.Printf("onlyoffice saved new version (file=%s)", fileID)
		return
	}
	n := o.saveFailures.Add(1)
	switch {
	case n == saveFailuresBeforeAlarm:
		log.Printf("onlyoffice save: FAILING, %d consecutive saves lost; edits are not reaching Drive (file=%s): %v",
			n, fileID, err)
	case n > saveFailuresBeforeAlarm && n%10 == 0:
		log.Printf("onlyoffice save: still failing after %d consecutive saves (file=%s): %v", n, fileID, err)
	default:
		log.Printf("onlyoffice save failed (file=%s): %v", fileID, err)
	}
}

// saveEditedFile downloads the edited file from the Document Server and saves it as a new version.
// The write is conditional on the version it snapshotted, so two saves landing together never
// overwrite a version that did not reach the history.
func (s *Server) saveEditedFile(r *http.Request, f db.StorageFile, url string) error {
	if s.storage == nil {
		return errStorageDisabled
	}
	data, err := s.fetchEditedFile(r.Context(), url)
	if err != nil {
		return err
	}
	sum := sha256.Sum256(data)
	hash := hex.EncodeToString(sum[:])
	blobKey := f.TenantID.String() + "/" + hash
	if exists, _ := s.storage.Exists(r.Context(), blobKey); !exists {
		if err := s.storage.Put(r.Context(), blobKey, bytes.NewReader(data), int64(len(data)), "application/octet-stream"); err != nil {
			return fmt.Errorf("store edited file: %w", err)
		}
	}
	cur := f
	for attempt := 0; attempt < 3; attempt++ {
		// Content identical to the current one: nothing changed, no new version.
		if hash == cur.Hash {
			return nil
		}
		// History: snapshots the CURRENT version before overwriting, so it can be listed/restored.
		if err := s.q.SnapshotFileVersion(r.Context(), db.SnapshotFileVersionParams{
			FileID: cur.ID, TenantID: cur.TenantID, BlobKey: cur.BlobKey, Hash: cur.Hash, Size: cur.Size, Version: cur.Version,
		}); err != nil {
			return fmt.Errorf("snapshot version %d: %w", cur.Version, err)
		}
		if !cur.OwnerUserID.Valid {
			// No owner row to match on: the conditional update cannot apply.
			_, err := s.q.UpdateStorageFileContent(r.Context(), db.UpdateStorageFileContentParams{
				ID: cur.ID, TenantID: cur.TenantID, BlobKey: blobKey, Hash: hash, Size: int64(len(data)),
			})
			return err
		}
		_, err := s.q.UpdateStorageFileContentIfVersion(r.Context(), db.UpdateStorageFileContentIfVersionParams{
			ID: cur.ID, TenantID: cur.TenantID, OwnerUserID: cur.OwnerUserID,
			BlobKey: blobKey, Hash: hash, Size: int64(len(data)), ExpectedVersion: cur.Version,
		})
		if err == nil {
			return nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return fmt.Errorf("update file content: %w", err)
		}
		// Another save landed in between: reload and snapshot that one too.
		if cur, err = s.q.GetStorageFileInTenant(r.Context(), db.GetStorageFileInTenantParams{ID: f.ID, TenantID: f.TenantID}); err != nil {
			return fmt.Errorf("reload file: %w", err)
		}
	}
	return errors.New("file kept changing during the save")
}

// fetchEditedFile downloads the edited file from the Document Server host only.
func (s *Server) fetchEditedFile(ctx context.Context, url string) ([]byte, error) {
	target, ok := s.office.fetchURLAllowed(url)
	if !ok {
		return nil, fmt.Errorf("onlyoffice: refused non-DocumentServer callback url %q", url)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		return nil, err
	}
	// Not following redirects (a 3xx could jump to an internal host) and with a timeout.
	client := &http.Client{
		Timeout: saveFetchTimeout,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return errors.New("onlyoffice: redirect on callback url blocked")
		},
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("fetch edited file: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("fetch edited file: status %d", resp.StatusCode)
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, s.maxUploadLimit()))
	if err != nil {
		return nil, fmt.Errorf("read edited file: %w", err)
	}
	return data, nil
}
