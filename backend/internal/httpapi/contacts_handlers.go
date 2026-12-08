package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/beskosorg/beskos/backend/internal/db"
)

// CONTACTS: company or person, in a single list. A person can belong to a company (company_id).
//
// VIEWING is governed by the GROUP: either I'm the owner, or I'm on a TEAM that one of the
// contact's groups was shared with (the query decides — see ListContacts). A person inherits from
// their company.
// EDITING/DELETING is owner-only — viewing ≠ touching. Leaving a NOTE belongs to whoever can view:
// commenting is not editing.

// contactOut is a list entry: the contact, the visible groups it belongs to, and whether the caller
// owns it (a contact seen through a shared group is read-only).
type contactOut struct {
	db.ListContactsRow
	GroupIDs []uuid.UUID `json:"group_ids"`
	IsOwner  bool        `json:"is_owner"`
}

func (s *Server) handleListContacts(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	rows, err := s.q.ListContacts(r.Context(), db.ListContactsParams{OwnerUserID: mu.ID, TenantID: mu.TenantID})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "contacts.failed")
		return
	}
	mems, err := s.q.ListVisibleContactMemberships(r.Context(), db.ListVisibleContactMembershipsParams{UserID: mu.ID, TenantID: mu.TenantID})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "contacts.failed")
		return
	}
	byContact := map[uuid.UUID][]uuid.UUID{}
	for _, m := range mems {
		byContact[m.ContactID] = append(byContact[m.ContactID], m.GroupID)
	}
	out := make([]contactOut, len(rows))
	for i, c := range rows {
		out[i] = contactOut{ListContactsRow: c, GroupIDs: orEmpty(byContact[c.ID]), IsOwner: c.OwnerUserID == mu.ID}
	}
	writeJSON(w, http.StatusOK, out)
}

type contactReq struct {
	Kind        string      `json:"kind"`
	Name        string      `json:"name"`
	Email       string      `json:"email"`
	Phone       string      `json:"phone"`
	Company     string      `json:"company"` // company as free text (when there's no company contact)
	Domain      string      `json:"domain"`
	Notes       string      `json:"notes"`
	Tags        []string    `json:"tags"`
	GroupIDs    []uuid.UUID `json:"group_ids"`
	Title       string      `json:"title"`
	Mobile      string      `json:"mobile"`
	IsWhatsapp  bool        `json:"is_whatsapp"`
	AllowPhone  bool        `json:"allow_phone"`
	AllowEmail  bool        `json:"allow_email"`
	CompanyID   string      `json:"company_id"`
	ExtraEmails []string    `json:"extra_emails"` // secondary emails (the primary one is Email)
	ExtraPhones []string    `json:"extra_phones"` // secondary phones (the primary one is Phone/Mobile)
	// Free-form custom fields (label → value), stored as JSONB.
	CustomFields map[string]string `json:"custom_fields"`
}

// customJSON serializes the custom fields (empty object if none).
func (r contactReq) customJSON() json.RawMessage {
	if len(r.CustomFields) == 0 {
		return json.RawMessage("{}")
	}
	b, err := json.Marshal(r.CustomFields)
	if err != nil {
		return json.RawMessage("{}")
	}
	return b
}

// cleanList strips empty/whitespace-only entries; nil becomes []string{} (the database's NOT NULL
// array).
func cleanList(in []string) []string {
	out := make([]string, 0, len(in))
	for _, s := range in {
		if t := strings.TrimSpace(s); t != "" {
			out = append(out, t)
		}
	}
	return out
}

// kind normalizes: unknown becomes 'person'.
func (r contactReq) kind() string {
	if r.Kind == "company" {
		return "company"
	}
	return "person"
}

func (r contactReq) tags() []string {
	if r.Tags == nil {
		return []string{}
	}
	return r.Tags
}

// companyID only applies to a person and only accepts a company contact the user CAN VIEW, in the
// same tenant. A company inside a company doesn't exist (the database's CHECK would reject it).
// companyID resolves the person's company: first the explicit one (raw); if there isn't one, it
// tries the automatic domain link (a company of the owner's with the same domain as the person).
// No network/third-party calls.
func (s *Server) companyID(ctx context.Context, mu db.MailUser, kind, raw, domain, email string) pgtype.UUID {
	if kind != "person" {
		return pgtype.UUID{}
	}
	if raw != "" {
		if id, err := uuid.Parse(raw); err == nil {
			c, err := s.q.GetContact(ctx, db.GetContactParams{ID: id, OwnerUserID: mu.ID, TenantID: mu.TenantID})
			if err == nil && c.Kind == "company" {
				return pgtype.UUID{Bytes: id, Valid: true}
			}
		}
	}
	// Automatic domain link: uses the given domain, or the email's.
	d := strings.TrimSpace(domain)
	if d == "" {
		d = domainOf(email)
	}
	if d == "" {
		return pgtype.UUID{}
	}
	co, err := s.q.FindCompanyByDomain(ctx, db.FindCompanyByDomainParams{TenantID: mu.TenantID, OwnerUserID: mu.ID, Domain: d})
	if err != nil {
		return pgtype.UUID{}
	}
	return pgtype.UUID{Bytes: co.ID, Valid: true}
}

// domainOf extracts the domain from an email (the part after the @), lowercased.
func domainOf(email string) string {
	i := strings.LastIndexByte(email, '@')
	if i < 0 || i == len(email)-1 {
		return ""
	}
	return strings.ToLower(strings.TrimSpace(email[i+1:]))
}

// handleEnrichContacts (POST): links people without a company to the owner's companies by domain.
// Idempotent.
func (s *Server) handleEnrichContacts(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	n, err := s.q.LinkPeopleByDomain(r.Context(), db.LinkPeopleByDomainParams{TenantID: mu.TenantID, OwnerUserID: mu.ID})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "contacts.enrich_failed")
		return
	}
	writeJSON(w, http.StatusOK, map[string]int64{"linked": n})
}

// syncGroups clears and rewrites the contact's N:N association with the groups. Only groups owned
// by the caller in their tenant are accepted; any other id is ignored by the query.
func (s *Server) syncGroups(ctx context.Context, mu db.MailUser, contactID uuid.UUID, groupIDs []uuid.UUID) {
	_ = s.q.ClearContactGroups(ctx, contactID)
	for _, g := range groupIDs {
		_ = s.q.AddContactToOwnGroup(ctx, db.AddContactToOwnGroupParams{
			ContactID: contactID, GroupID: g, OwnerUserID: mu.ID, TenantID: mu.TenantID,
		})
	}
}

func (s *Server) handleCreateContact(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	var req contactReq
	if !decode(w, r, &req) {
		return
	}
	if strings.TrimSpace(req.Name) == "" {
		writeErr(w, http.StatusBadRequest, "contacts.name_required")
		return
	}
	c, err := s.q.CreateContact(r.Context(), db.CreateContactParams{
		TenantID: mu.TenantID, OwnerUserID: mu.ID, Kind: req.kind(), Name: strings.TrimSpace(req.Name),
		Email: req.Email, Phone: req.Phone, Company: req.Company, Domain: req.Domain,
		Notes: req.Notes, Tags: req.tags(), Title: req.Title, Mobile: req.Mobile,
		IsWhatsapp: req.IsWhatsapp, AllowPhone: req.AllowPhone, AllowEmail: req.AllowEmail,
		CompanyID:   s.companyID(r.Context(), mu, req.kind(), req.CompanyID, req.Domain, req.Email),
		ExtraEmails: cleanList(req.ExtraEmails), ExtraPhones: cleanList(req.ExtraPhones),
		CustomFields: req.customJSON(),
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "contacts.create_failed")
		return
	}
	s.syncGroups(r.Context(), mu, c.ID, req.GroupIDs)
	writeJSON(w, http.StatusCreated, c)
}

func (s *Server) handleUpdateContact(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "contacts.invalid_id")
		return
	}
	var req contactReq
	if !decode(w, r, &req) {
		return
	}
	if strings.TrimSpace(req.Name) == "" {
		writeErr(w, http.StatusBadRequest, "contacts.name_required")
		return
	}
	// UpdateContact filters by owner_user_id: whoever can view but isn't the owner gets a 404 —
	// never an edit.
	c, err := s.q.UpdateContact(r.Context(), db.UpdateContactParams{
		ID: id, OwnerUserID: mu.ID, Kind: req.kind(), Name: strings.TrimSpace(req.Name),
		Email: req.Email, Phone: req.Phone, Company: req.Company, Domain: req.Domain,
		Notes: req.Notes, Tags: req.tags(), Title: req.Title, Mobile: req.Mobile,
		IsWhatsapp: req.IsWhatsapp, AllowPhone: req.AllowPhone, AllowEmail: req.AllowEmail,
		CompanyID:   s.companyID(r.Context(), mu, req.kind(), req.CompanyID, req.Domain, req.Email),
		ExtraEmails: cleanList(req.ExtraEmails), ExtraPhones: cleanList(req.ExtraPhones),
		CustomFields: req.customJSON(),
	})
	if err != nil {
		writeErr(w, http.StatusNotFound, "contacts.not_owner")
		return
	}
	s.syncGroups(r.Context(), mu, c.ID, req.GroupIDs)
	writeJSON(w, http.StatusOK, c)
}

func (s *Server) handleDeleteContact(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "contacts.invalid_id")
		return
	}
	if err := s.q.DeleteContact(r.Context(), db.DeleteContactParams{ID: id, OwnerUserID: mu.ID}); err != nil {
		writeErr(w, http.StatusInternalServerError, "contacts.delete_failed")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
}

// contactOr404 loads the contact while respecting group-based visibility.
func (s *Server) contactOr404(w http.ResponseWriter, r *http.Request) (db.GetContactRow, bool) {
	mu := mailUserFrom(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "contacts.invalid_id")
		return db.GetContactRow{}, false
	}
	c, err := s.q.GetContact(r.Context(), db.GetContactParams{ID: id, OwnerUserID: mu.ID, TenantID: mu.TenantID})
	if err != nil {
		writeErr(w, http.StatusNotFound, "contacts.not_found")
		return db.GetContactRow{}, false
	}
	return c, true
}

// handleGetContact: the contact's record. A company comes with its people; `is_owner` tells the
// UI whether to show the edit button (the API refuses the edit either way).
func (s *Server) handleGetContact(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	c, ok := s.contactOr404(w, r)
	if !ok {
		return
	}
	groups, err := s.q.ListVisibleContactGroupsOf(r.Context(), db.ListVisibleContactGroupsOfParams{
		ContactID: c.ID, UserID: mu.ID, TenantID: mu.TenantID,
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "contacts.failed")
		return
	}
	out := map[string]any{
		"contact": c, "group_ids": orEmpty(groups),
		"people": []db.Contact{}, "is_owner": c.OwnerUserID == mu.ID,
	}
	if c.Kind == "company" {
		people, err := s.q.ListCompanyPeople(r.Context(), db.ListCompanyPeopleParams{
			CompanyID: pgtype.UUID{Bytes: c.ID, Valid: true}, TenantID: mu.TenantID,
		})
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "contacts.failed")
			return
		}
		out["people"] = orEmpty(people)
	}
	writeJSON(w, http.StatusOK, out)
}

// ---- Contact notes, tasks, and tickets ----

func (s *Server) handleListCrmNotes(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	c, ok := s.contactOr404(w, r)
	if !ok {
		return
	}
	notes, err := s.q.ListContactNotes(r.Context(), db.ListContactNotesParams{ContactID: c.ID, TenantID: mu.TenantID})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "crm.note_failed")
		return
	}
	writeJSON(w, http.StatusOK, orEmpty(notes))
}

func (s *Server) handleCreateCrmNote(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	c, ok := s.contactOr404(w, r)
	if !ok {
		return
	}
	var req struct {
		Body string `json:"body"`
	}
	if !decode(w, r, &req) {
		return
	}
	if strings.TrimSpace(req.Body) == "" {
		writeErr(w, http.StatusBadRequest, "crm.note_empty")
		return
	}
	// Commenting is not editing: whoever can VIEW the contact can leave a note, even without being
	// the owner.
	n, err := s.q.CreateContactNote(r.Context(), db.CreateContactNoteParams{
		TenantID: mu.TenantID, ContactID: c.ID, AuthorID: mu.ID, Body: strings.TrimSpace(req.Body),
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "crm.note_failed")
		return
	}
	writeJSON(w, http.StatusCreated, n)
}

func (s *Server) handleDeleteCrmNote(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "crm.invalid_id")
		return
	}
	// Only the author can delete their own note.
	if err := s.q.DeleteCrmNote(r.Context(), db.DeleteCrmNoteParams{ID: id, AuthorID: mu.ID}); err != nil {
		writeErr(w, http.StatusInternalServerError, "crm.note_failed")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
}

func (s *Server) handleListContactTasks(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	c, ok := s.contactOr404(w, r)
	if !ok {
		return
	}
	cards, err := s.q.ListContactCards(r.Context(), db.ListContactCardsParams{
		ContactID: pgtype.UUID{Bytes: c.ID, Valid: true}, TenantID: mu.TenantID,
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "contacts.failed")
		return
	}
	writeJSON(w, http.StatusOK, orEmpty(cards))
}

// handleListColleagues returns the tenant's colleagues for the assignee selectors. Open to any
// authenticated user on purpose: assigning work is an everyday thing, and the alternative (giving
// members.view to everyone) would hand over role and MFA status along with it.
func (s *Server) handleListColleagues(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	rows, err := s.q.ListColleagues(r.Context(), mu.TenantID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "colleagues.failed")
		return
	}
	writeJSON(w, http.StatusOK, orEmpty(rows))
}
