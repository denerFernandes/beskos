package httpapi

import (
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/beskosorg/beskos/backend/internal/db"
)

// docTokenTTL bounds the token in the document URL: the Document Server fetches the file when
// the session opens. docCallbackTTL bounds the callback URL token, which must outlive the longest
// editing session; access is re-checked on every callback, so a long validity grants nothing a
// revoked user or link still had.
const (
	docTokenTTL    = 10 * time.Hour
	docCallbackTTL = 14 * 24 * time.Hour
)

// aiPluginGUID is the Document Server's native AI plugin (autostart in the authenticated editor).
const aiPluginGUID = "asc.{9DC93CDB-B576-4F0C-B55E-FCC9C48DD007}"

var errStorageDisabled = errors.New("storage disabled")

// handleEditSession opens an office editing session: returns the Document Server's api.js and
// the JWT-signed config the editor consumes, with the mode (view or edit) resolved from the
// caller's write access.
func (s *Server) handleEditSession(w http.ResponseWriter, r *http.Request) {
	if s.office == nil {
		writeErr(w, http.StatusServiceUnavailable, "files.editing_disabled")
		return
	}
	if !s.storageReady(w) {
		return
	}
	mu := mailUserFrom(r.Context())
	f, canWrite, ok := s.resolveDocAccess(w, r, mu)
	if !ok {
		return
	}
	// Office editing is gated by plan: a plan without OnlyOffice edit downgrades to view-only.
	if canWrite && !s.tenantPlanByID(r.Context(), mu.TenantID).OnlyOfficeEdit {
		canWrite = false
	}
	ext := extOf(f.Name)
	if !officeExts[ext] {
		writeErr(w, http.StatusUnprocessableEntity, "files.not_editable")
		return
	}
	lang := r.URL.Query().Get("lang")
	if lang == "" {
		lang = "pt-BR"
	}
	// Editor UI theme matching Beskos (light/dark). Free params (standard branding).
	darkTheme := r.URL.Query().Get("theme") == "dark"
	claims := docClaims{FileID: f.ID, UserID: mu.ID, TenantID: mu.TenantID, CanWrite: canWrite}
	token, cbToken := s.office.mintDocTokens(claims)
	base := s.office.filesHostURL
	key := docKey(f.ID, f.Version)

	// Strips the chrome down to integrate with Beskos. The header branding is ours (applyBranding),
	// which requires the branding patch on the Document Server; attribution to Ascensio System SIA
	// stays in "About". See onlyoffice_branding.go.
	customization := officeChrome(darkTheme, true)
	// Close button IN the editor's header (avoids needing our own bar on top). Only shows up if
	// the client registers the onRequestClose event — it decides where to go back to. No `text`:
	// the Document Server uses its own string, already translated via `lang` (law §4.6).
	customization["close"] = map[string]any{"visible": true}
	s.office.applyBranding(customization)

	config := map[string]any{
		"document": map[string]any{
			"fileType": ext,
			"key":      key,
			"title":    f.Name,
			"url":      base + "/doc/files/" + f.ID.String() + "/download?token=" + token,
			"permissions": map[string]any{
				"edit": canWrite, "download": true, "print": true,
			},
		},
		"documentType": documentType(ext),
		"editorConfig": map[string]any{
			"mode":        map[bool]string{true: "edit", false: "view"}[canWrite],
			"lang":        lang,
			"user":        map[string]any{"id": mu.ID.String(), "name": mu.Name},
			"callbackUrl": base + "/doc/callback/" + f.ID.String() + "?token=" + cbToken,
			// Plugins ENABLED in the authenticated editor (the AI one is used here; the public one has no plugins).
			"plugins": map[string]any{
				"autostart": []string{aiPluginGUID},
			},
			"customization": customization,
		},
	}
	signed, err := s.office.jwtSign(config)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "files.editor_config_failed")
		return
	}
	config["token"] = signed

	writeJSON(w, http.StatusOK, map[string]any{
		"apiJs":    s.office.publicURL + "/web-apps/apps/api/documents/api.js",
		"config":   config,
		"canWrite": canWrite,
		"name":     f.Name,
	})
}

// resolveDocAccess decides whether the user can open the file and whether they can write. File
// owner can write; shared as "editor" can write; "reader" opens for viewing only; no link → 403.
// Always isolated by tenant (law §5.1) and checking ownership/sharing (law §5.2).
func (s *Server) resolveDocAccess(w http.ResponseWriter, r *http.Request, mu db.MailUser) (db.StorageFile, bool, bool) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "storage.invalid_id")
		return db.StorageFile{}, false, false
	}
	f, canWrite, err := s.driveReadableFile(r.Context(), mu, id)
	switch {
	case errors.Is(err, errFileNoAccess):
		writeErr(w, http.StatusForbidden, "files.no_access")
		return db.StorageFile{}, false, false
	case err != nil:
		writeErr(w, http.StatusNotFound, "storage.not_found")
		return db.StorageFile{}, false, false
	}
	return f, canWrite, true
}

// orgSharePrincipal is the sentinel "principal" for an ORGANIZATION-LEVEL share: any authenticated
// tenant member gets the granted access (reader/editor). It's not an email — the leading "@"
// guarantees it never collides with a real address.
const orgSharePrincipal = "@org"

// shareAccess computes a user's access to a file from the shares: the BEST of the direct share
// (by email) and the organization share. Editor beats reader. (canWrite, has).
func shareAccess(shares []db.StorageShare, email string) (canWrite, has bool) {
	for _, sh := range shares {
		if strings.EqualFold(sh.Principal, email) || sh.Principal == orgSharePrincipal {
			has = true
			if sh.Level == "editor" {
				canWrite = true
			}
		}
	}
	return
}

// docAuth validates the query's HMAC token and loads the file (isolated by tenant, law §5.1).
func (s *Server) docAuth(w http.ResponseWriter, r *http.Request) (docClaims, db.StorageFile, bool) {
	var cl docClaims
	if s.office == nil {
		w.WriteHeader(http.StatusServiceUnavailable)
		return cl, db.StorageFile{}, false
	}
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		w.WriteHeader(http.StatusBadRequest)
		return cl, db.StorageFile{}, false
	}
	cl, ok := s.office.parseToken(r.URL.Query().Get("token"))
	if !ok || cl.FileID != id {
		w.WriteHeader(http.StatusForbidden)
		return cl, db.StorageFile{}, false
	}
	f, err := s.q.GetStorageFileInTenant(r.Context(), db.GetStorageFileInTenantParams{ID: id, TenantID: cl.TenantID})
	if err != nil {
		w.WriteHeader(http.StatusNotFound)
		return cl, db.StorageFile{}, false
	}
	return cl, f, true
}

// handleDocDownload: the Document Server fetches the file's content here. The URL travels
// through the browser in the editor config, so access is re-checked now, and a public link with
// download disabled only serves a request signed by the Document Server.
func (s *Server) handleDocDownload(w http.ResponseWriter, r *http.Request) {
	cl, f, ok := s.docAuth(w, r)
	if !ok {
		return
	}
	if !s.storageReady(w) {
		return
	}
	acc := s.docLiveAccess(r.Context(), cl, f)
	if !acc.read || (!acc.download && !s.office.fromDocumentServer(r, f.ID)) {
		w.WriteHeader(http.StatusForbidden)
		return
	}
	obj, err := s.storage.Get(r.Context(), f.BlobKey)
	if err != nil {
		w.WriteHeader(http.StatusBadGateway)
		return
	}
	defer obj.Close()
	w.Header().Set("Content-Type", "application/octet-stream")
	_, _ = io.Copy(w, obj)
}
