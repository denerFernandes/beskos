package httpapi

// Drive access and link rules: who may remove a share, what a trashed file still serves, how a
// public link keeps its settings when edited, what deleting a folder sends to the trash, and what
// the Document Server endpoints accept. The database is the per-name fake of chat_security_test.go.

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/beskosorg/beskos/backend/internal/db"
)

func driveFile(owner db.MailUser) db.StorageFile {
	return db.StorageFile{ID: uuid.New(), TenantID: owner.TenantID, OwnerUserID: ownerPg(owner),
		Name: "plan.docx", Hash: "h1", BlobKey: "k1", Version: 1}
}

func TestResolveLinkSettingsKeepsWhatIsNotSent(t *testing.T) {
	exp := pgtype.Timestamptz{Time: time.Now().Add(24 * time.Hour), Valid: true}
	cur := &db.FileLink{ExpiresAt: exp, PasswordHash: "hash", Permission: "edit", AllowDownload: false}
	off := false

	st, err := resolveLinkSettings(linkReq{AllowDownload: &off}, cur)
	if err != nil || st.pwHash != "hash" || !st.expires.Time.Equal(exp.Time) || st.perm != "edit" || st.allowDl {
		t.Errorf("toggling download changed other settings: %+v %v", st, err)
	}

	empty := ""
	st, _ = resolveLinkSettings(linkReq{Password: &empty}, cur)
	if st.pwHash != "" {
		t.Errorf("an empty password must remove it, got %q", st.pwHash)
	}

	zero := 0
	st, _ = resolveLinkSettings(linkReq{ExpiresDays: &zero}, cur)
	if st.expires.Valid {
		t.Errorf("expires_days 0 must clear the expiry, got %v", st.expires)
	}

	st, _ = resolveLinkSettings(linkReq{}, nil)
	if st.pwHash != "" || !st.expires.Valid || st.perm != "view" || !st.allowDl {
		t.Errorf("new link defaults wrong: %+v", st)
	}
}

func TestCreateFileLinkKeepsPasswordAndReplacesExpiredRow(t *testing.T) {
	owner := person("user", false)
	f := driveFile(owner)
	link := db.FileLink{FileID: f.ID, TenantID: f.TenantID, Token: "tok", PasswordHash: "secret-hash", Permission: "view", AllowDownload: true}

	srv, fdb := newChatServer(t, map[string]any{"GetStorageFile": f, "GetFileLinkByFile": link, "UpdateFileLink": link}, nil)
	w := call(srv.handleCreateFileLink, owner, `{"allow_download":false}`, map[string]string{"id": f.ID.String()})
	if w.Code != http.StatusOK {
		t.Fatalf("update: %d %s", w.Code, w.Body)
	}
	if args := fdb.rowArgs["UpdateFileLink"]; len(args) < 3 || args[2] != "secret-hash" {
		t.Errorf("editing the link must keep its password hash, wrote %v", args)
	}

	// No valid link (expired row left behind): the stale row is removed before the insert.
	srv, fdb = newChatServer(t, map[string]any{"GetStorageFile": f, "CreateFileLink": link}, nil)
	w = call(srv.handleCreateFileLink, owner, `{}`, map[string]string{"id": f.ID.String()})
	if w.Code != http.StatusCreated {
		t.Fatalf("create: %d %s", w.Code, w.Body)
	}
	if fdb.execArgs("DeleteFileLinkByFile") == nil {
		t.Error("an expired row must be cleared before creating a new link")
	}
}

func TestDeleteShareRequiresOwnerAndFile(t *testing.T) {
	owner, other := person("user", false), person("user", false)
	f := driveFile(owner)
	params := map[string]string{"id": f.ID.String(), "shareId": uuid.NewString()}

	srv, fdb := newChatServer(t, map[string]any{}, nil) // GetStorageFile finds nothing for a non-owner
	checkCode(t, "non-owner", call(srv.handleDeleteShare, other, "", params), http.StatusNotFound, "storage.not_found")
	if fdb.execArgs("DeleteShare") != nil {
		t.Error("a non-owner must not reach DeleteShare")
	}

	srv, fdb = newChatServer(t, map[string]any{"GetStorageFile": f}, nil)
	if w := call(srv.handleDeleteShare, owner, "", params); w.Code != http.StatusOK {
		t.Fatalf("owner: %d %s", w.Code, w.Body)
	}
	if args := fdb.execArgs("DeleteShare"); len(args) != 3 || args[1] != f.ID {
		t.Errorf("DeleteShare must be scoped to the file, args %v", args)
	}
}

func TestTrashedFileIsOnlyReadableByItsOwner(t *testing.T) {
	owner, colleague := person("user", false), person("user", false)
	f := driveFile(owner)
	f.DeletedAt = pgtype.Timestamptz{Time: time.Now(), Valid: true}
	share := db.StorageShare{ID: uuid.New(), FileID: f.ID, TenantID: f.TenantID, Principal: colleague.Email, Level: "editor"}
	srv, _ := newChatServer(t, map[string]any{"GetStorageFileInTenant": f}, map[string][]any{"ListSharesByFile": {share}})

	if _, _, err := srv.driveReadableFile(t.Context(), colleague, f.ID); err != errFileNotFound {
		t.Errorf("shared user reached a trashed file: %v", err)
	}
	if _, canWrite, err := srv.driveReadableFile(t.Context(), owner, f.ID); err != nil || !canWrite {
		t.Errorf("owner must still reach the trashed file: %v", err)
	}
	f.DeletedAt = pgtype.Timestamptz{}
	srv, _ = newChatServer(t, map[string]any{"GetStorageFileInTenant": f}, map[string][]any{"ListSharesByFile": {share}})
	if _, canWrite, err := srv.driveReadableFile(t.Context(), colleague, f.ID); err != nil || !canWrite {
		t.Errorf("editor share must read and write an active file: %v", err)
	}
}

func TestFolderSubtree(t *testing.T) {
	root, child, grandchild, other := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	pg := func(id uuid.UUID) pgtype.UUID { return pgtype.UUID{Bytes: id, Valid: true} }
	all := []db.StorageFolder{
		{ID: root}, {ID: child, ParentID: pg(root)}, {ID: grandchild, ParentID: pg(child)}, {ID: other},
	}
	got := folderSubtree(all, root)
	if len(got) != 3 || got[0] != root {
		t.Fatalf("subtree = %v", got)
	}
	for _, id := range got {
		if id == other {
			t.Error("a sibling folder is not part of the subtree")
		}
	}
}

func TestDeleteFolderTrashesItsFiles(t *testing.T) {
	owner := person("user", false)
	folder := db.StorageFolder{ID: uuid.New(), TenantID: owner.TenantID, OwnerUserID: owner.ID, Name: "Clients"}
	srv, fdb := newChatServer(t, map[string]any{"GetFolder": folder}, map[string][]any{"ListAllFoldersByOwner": {folder}})
	fdb.tags = map[string]string{"TrashFilesInFolders": "UPDATE 4"}
	w := call(srv.handleDeleteFolder, owner, "", map[string]string{"id": folder.ID.String()})
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"trashed_files":4`) {
		t.Fatalf("delete folder: %d %s", w.Code, w.Body)
	}
	if fdb.execArgs("TrashFilesInFolders") == nil || fdb.execArgs("DeleteFolder") == nil {
		t.Error("the files must go to the trash before the folder is deleted")
	}
}

func newOfficeServer(t *testing.T, rows map[string]any, lists map[string][]any) *Server {
	srv, _ := newChatServer(t, rows, lists)
	srv.EnableOnlyOffice("http://ds.test", "", "http://api.test", "jwt-secret", "token-secret")
	return srv
}

func docRequest(method, target, body string, id uuid.UUID) *http.Request {
	r := httptest.NewRequest(method, target, strings.NewReader(body))
	rc := chi.NewRouteContext()
	rc.URLParams.Add("id", id.String())
	return r.WithContext(context.WithValue(r.Context(), chi.RouteCtxKey, rc))
}

func TestDocDownloadOfNoDownloadLinkNeedsDocumentServer(t *testing.T) {
	owner := person("user", false)
	f := driveFile(owner)
	link := db.FileLink{FileID: f.ID, TenantID: f.TenantID, Token: "tok", Permission: "view", AllowDownload: false}
	srv := newOfficeServer(t, map[string]any{"GetStorageFileInTenant": f, "GetFileLinkByFile": link}, nil)

	tok, _ := srv.office.mintDocTokens(docClaims{FileID: f.ID, UserID: uuid.Nil, TenantID: f.TenantID})
	target := "/doc/files/" + f.ID.String() + "/download?token=" + tok
	config, _ := srv.office.jwtSign(map[string]any{"document": map[string]any{"url": "http://api.test" + target}})
	ds, _ := srv.office.jwtSign(map[string]any{"payload": map[string]any{"url": "http://api.test" + target}})

	for _, c := range []struct {
		name, auth string
		allowed    bool
	}{{"anonymous browser", "", false}, {"browser replaying the config token", config, false}, {"document server", ds, true}} {
		r := docRequest(http.MethodGet, target, "", f.ID)
		if c.auth != "" {
			r.Header.Set("Authorization", "Bearer "+c.auth)
		}
		allowed := srv.office.fromDocumentServer(r, f.ID)
		if allowed != c.allowed {
			t.Errorf("%s: fromDocumentServer = %v", c.name, allowed)
		}
		acc := srv.docLiveAccess(r.Context(), docClaims{UserID: uuid.Nil, TenantID: f.TenantID}, f)
		if !acc.read || acc.download {
			t.Errorf("%s: live access %+v", c.name, acc)
		}
	}
}

func TestDocCallbackTakesFieldsFromSignedToken(t *testing.T) {
	owner := person("user", false)
	f := driveFile(owner)
	srv := newOfficeServer(t, map[string]any{"GetStorageFileInTenant": f, "GetMailUserInTenant": owner}, nil)
	_, cb := srv.office.mintDocTokens(docClaims{FileID: f.ID, UserID: owner.ID, TenantID: f.TenantID, CanWrite: true})
	target := "/doc/callback/" + f.ID.String() + "?token=" + cb

	post := func(claims map[string]any) int {
		tok, _ := srv.office.jwtSign(claims)
		w := httptest.NewRecorder()
		srv.handleDocCallback(w, docRequest(http.MethodPost, target, `{"status":2,"url":"http://evil","token":"`+tok+`"}`, f.ID))
		return w.Code
	}
	if code := post(map[string]any{"document": map[string]any{"key": docKey(f.ID, 1)}}); code != http.StatusForbidden {
		t.Errorf("an editor config token must not pass as a callback, got %d", code)
	}
	if code := post(map[string]any{"status": 4, "key": "foreign"}); code != http.StatusForbidden {
		t.Errorf("a key of another document must be refused, got %d", code)
	}
	if code := post(map[string]any{"status": 4, "key": docKey(f.ID, 1)}); code != http.StatusOK {
		t.Errorf("a valid close callback must be accepted, got %d", code)
	}
}

func TestDocKeyVersion(t *testing.T) {
	id := uuid.New()
	if v := docKeyVersion(id, 5, docKey(id, 3)); v != 3 {
		t.Errorf("docKeyVersion = %d, want 3", v)
	}
	if v := docKeyVersion(id, 5, docKey(uuid.New(), 3)); v != 0 {
		t.Errorf("a key of another file matched version %d", v)
	}
}

func TestKeepOfficeExt(t *testing.T) {
	for _, c := range []struct{ old, in, want string }{
		{"Budget.xlsx", "Budget 2027", "Budget 2027.xlsx"},
		{"Budget.xlsx", "Budget 2027.XLSX", "Budget 2027.XLSX"},
		{"Budget.xlsx", "Budget.pdf", "Budget.pdf.xlsx"},
		{"photo.png", "holiday", "holiday"},
		{"Notes.docx", "", ""},
	} {
		if got := keepOfficeExt(c.old, c.in); got != c.want {
			t.Errorf("keepOfficeExt(%q, %q) = %q, want %q", c.old, c.in, got, c.want)
		}
	}
}
