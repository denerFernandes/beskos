package httpapi

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/beskosorg/beskos/backend/internal/storage"
)

// A file another app still uses (chat, wiki, tasks) is never purged: the purge answers 409 and
// emptying the trash keeps it and reports it.
func TestPurgeKeepsFilesInUse(t *testing.T) {
	owner := person("user", false)
	f := driveFile(owner)

	srv, fdb := newChatServer(t, map[string]any{"GetStorageFile": f, "FileInUse": true}, nil)
	srv.storage = &storage.Service{}
	w := call(srv.handlePurgeFile, owner, ``, map[string]string{"id": f.ID.String()})
	checkCode(t, "purge in use", w, http.StatusConflict, "storage.file_in_use")
	if fdb.execArgs("DeleteStorageFile") != nil {
		t.Error("a file in use must not be deleted")
	}

	srv, fdb = newChatServer(t, map[string]any{"FileInUse": true}, map[string][]any{"ListTrashedFiles": {f}})
	srv.storage = &storage.Service{}
	w = call(srv.handleEmptyTrash, owner, ``, nil)
	if w.Code != http.StatusOK {
		t.Fatalf("empty trash: %d %s", w.Code, w.Body)
	}
	var out struct {
		Count int `json:"count"`
		Kept  int `json:"kept"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil || out.Count != 0 || out.Kept != 1 {
		t.Errorf("empty trash = %+v (%v), want count 0 kept 1", out, err)
	}
	if fdb.execArgs("DeleteStorageFile") != nil {
		t.Error("emptying the trash must keep a file in use")
	}
}
