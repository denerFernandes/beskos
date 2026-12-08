package httpapi

import (
	"encoding/json"
	"fmt"
	"net/http"
	"sort"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/beskosorg/beskos/backend/internal/db"
)

// Merging duplicates + contact photo/avatar.

func orDefault(a, b string) string {
	if strings.TrimSpace(a) == "" {
		return b
	}
	return a
}

// unionStr joins two lists without duplicating (preserves order: a first).
func unionStr(a, b []string) []string {
	seen := map[string]bool{}
	out := make([]string, 0, len(a)+len(b))
	for _, v := range append(append([]string{}, a...), b...) {
		if v == "" || seen[v] {
			continue
		}
		seen[v] = true
		out = append(out, v)
	}
	return out
}

// mergeCustom merges two JSON objects of custom fields. On a key present in both with different
// values, keep's value stays under the key and the duplicate's value is stored under "<key> (2)",
// "<key> (3)"…, so no value is dropped.
func mergeCustom(keep, merge json.RawMessage) json.RawMessage {
	km, mm := map[string]string{}, map[string]string{}
	_ = json.Unmarshal(keep, &km)
	_ = json.Unmarshal(merge, &mm)
	keys := make([]string, 0, len(mm))
	for k := range mm {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		v := mm[k]
		cur, ok := km[k]
		switch {
		case !ok:
			km[k] = v
		case cur == v || strings.TrimSpace(v) == "":
		default:
			for n := 2; ; n++ {
				alt := fmt.Sprintf("%s (%d)", k, n)
				if existing, taken := km[alt]; !taken {
					km[alt] = v
					break
				} else if existing == v {
					break
				}
			}
		}
	}
	if len(km) == 0 {
		return json.RawMessage("{}")
	}
	b, err := json.Marshal(km)
	if err != nil {
		return json.RawMessage("{}")
	}
	return b
}

// withoutFold drops from list the entries equal (case-insensitively) to any of the excluded values.
func withoutFold(list []string, exclude ...string) []string {
	out := make([]string, 0, len(list))
	for _, v := range list {
		drop := false
		for _, x := range exclude {
			if x != "" && strings.EqualFold(strings.TrimSpace(v), strings.TrimSpace(x)) {
				drop = true
				break
			}
		}
		if !drop {
			out = append(out, v)
		}
	}
	return out
}

// mergedContact computes the fields keep has after absorbing dup. Name, title, company and domain
// stay keep's when set and take dup's otherwise. Dup's primary e-mail, phone and mobile are never
// dropped: when keep already has a different value they go to the secondary e-mail/phone lists.
// Tags, secondary lists, notes and custom fields are united.
func mergedContact(keep, dup db.GetContactRow) db.MergeContactIntoParams {
	email := orDefault(keep.Email, dup.Email)
	phone := orDefault(keep.Phone, dup.Phone)
	mobile := orDefault(keep.Mobile, dup.Mobile)
	emails := unionFold(keep.ExtraEmails, append([]string{dup.Email}, dup.ExtraEmails...))
	phones := unionFold(keep.ExtraPhones, append([]string{dup.Phone, dup.Mobile}, dup.ExtraPhones...))
	companyID := keep.CompanyID
	if !companyID.Valid {
		companyID = dup.CompanyID
	}
	avatar := keep.AvatarFileID
	if !avatar.Valid {
		avatar = dup.AvatarFileID
	}
	notes := keep.Notes
	if n := strings.TrimSpace(dup.Notes); n != "" && !strings.Contains(notes, n) {
		notes = strings.TrimSpace(notes + "\n" + dup.Notes)
	}
	return db.MergeContactIntoParams{
		Email: email, Phone: phone, Mobile: mobile,
		Company: orDefault(keep.Company, dup.Company), Domain: orDefault(keep.Domain, dup.Domain),
		Title: orDefault(keep.Title, dup.Title), Notes: notes, Tags: unionStr(keep.Tags, dup.Tags),
		IsWhatsapp: keep.IsWhatsapp || dup.IsWhatsapp, CompanyID: companyID, AvatarFileID: avatar,
		ExtraEmails:  withoutFold(emails, email),
		ExtraPhones:  withoutFold(phones, phone, mobile),
		CustomFields: mergeCustom(keep.CustomFields, dup.CustomFields),
	}
}

// unionFold joins two lists, trimming entries and skipping blanks and case-insensitive repeats
// (a first).
func unionFold(a, b []string) []string {
	seen := map[string]bool{}
	out := make([]string, 0, len(a)+len(b))
	for _, v := range append(append([]string{}, a...), b...) {
		t := strings.TrimSpace(v)
		k := strings.ToLower(t)
		if t == "" || seen[k] {
			continue
		}
		seen[k] = true
		out = append(out, t)
	}
	return out
}

// handleMergeContacts merges the `merge_id` contact into `id` (keep) and deletes the duplicate.
// Both must belong to the caller and be of the same kind. The whole merge is one SQL statement, so
// a failure leaves both contacts untouched.
func (s *Server) handleMergeContacts(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	keepID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "contacts.invalid_id")
		return
	}
	var req struct {
		MergeID string `json:"merge_id"`
	}
	if !decode(w, r, &req) {
		return
	}
	mergeID, err := uuid.Parse(req.MergeID)
	if err != nil || mergeID == keepID {
		writeErr(w, http.StatusBadRequest, "contacts.invalid_merge")
		return
	}
	keep, err1 := s.q.GetContact(r.Context(), db.GetContactParams{ID: keepID, OwnerUserID: mu.ID, TenantID: mu.TenantID})
	dup, err2 := s.q.GetContact(r.Context(), db.GetContactParams{ID: mergeID, OwnerUserID: mu.ID, TenantID: mu.TenantID})
	// Only the owner can merge (editing is not viewing): both must carry the caller's owner_user_id.
	if err1 != nil || err2 != nil || keep.OwnerUserID != mu.ID || dup.OwnerUserID != mu.ID {
		writeErr(w, http.StatusNotFound, "contacts.not_owner")
		return
	}
	if keep.Kind != dup.Kind {
		writeErr(w, http.StatusBadRequest, "contacts.merge_kind_mismatch")
		return
	}
	p := mergedContact(keep, dup)
	p.KeepID, p.MergeID, p.OwnerUserID, p.TenantID = keepID, mergeID, mu.ID, mu.TenantID
	n, err := s.q.MergeContactInto(r.Context(), p)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "contacts.merge_failed")
		return
	}
	if n == 0 {
		writeErr(w, http.StatusNotFound, "contacts.not_owner")
		return
	}
	out, err := s.q.GetContact(r.Context(), db.GetContactParams{ID: keepID, OwnerUserID: mu.ID, TenantID: mu.TenantID})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "contacts.merge_failed")
		return
	}
	writeJSON(w, http.StatusOK, out)
}

// handleSetContactAvatar links (or unlinks) the contact's photo to a file already uploaded by the
// owner via /api/files. Reuses storage and the /thumb endpoint — no new image pipeline.
func (s *Server) handleSetContactAvatar(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "contacts.invalid_id")
		return
	}
	var req struct {
		FileID string `json:"file_id"` // empty = remove the photo
	}
	if !decode(w, r, &req) {
		return
	}
	var avatar pgtype.UUID
	if req.FileID != "" {
		fid, perr := uuid.Parse(req.FileID)
		if perr != nil {
			writeErr(w, http.StatusBadRequest, "contacts.invalid_id")
			return
		}
		if _, ferr := s.q.GetStorageFile(r.Context(), db.GetStorageFileParams{ID: fid, OwnerUserID: ownerPg(mu)}); ferr != nil {
			writeErr(w, http.StatusNotFound, "storage.not_found") // the file must belong to the owner
			return
		}
		avatar = pgtype.UUID{Bytes: fid, Valid: true}
	}
	c, err := s.q.SetContactAvatar(r.Context(), db.SetContactAvatarParams{ID: id, OwnerUserID: mu.ID, AvatarFileID: avatar})
	if err != nil {
		writeErr(w, http.StatusNotFound, "contacts.not_owner")
		return
	}
	writeJSON(w, http.StatusOK, c)
}
