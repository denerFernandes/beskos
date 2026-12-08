package httpapi

import (
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/beskosorg/beskos/backend/internal/db"
)

// ---- Contact groups and their sharing with TEAMS ----

// sharedRef is a sharing target (team or person) in the {id,name} format the picker consumes.
type sharedRef struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// handleSetGroupShares changes WHO the group is shared with — teams AND/OR people. Only the
// group's OWNER decides (otherwise anyone could open someone else's address book for themselves or
// their team).
func (s *Server) handleSetGroupShares(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "contacts.invalid_id")
		return
	}
	var req struct {
		UserGroupIDs []string `json:"user_group_ids"` // teams
		UserIDs      []string `json:"user_ids"`       // people
	}
	if !decode(w, r, &req) {
		return
	}
	g, err := s.q.GetContactGroupOwned(r.Context(), db.GetContactGroupOwnedParams{ID: id, OwnerUserID: mu.ID})
	if err != nil {
		writeErr(w, http.StatusNotFound, "contacts.not_owner")
		return
	}
	// Teams: replaces the set with the one sent (only the tenant's own).
	_ = s.q.ClearGroupShares(r.Context(), g.ID)
	for _, raw := range req.UserGroupIDs {
		ugid, err := uuid.Parse(raw)
		if err != nil {
			continue
		}
		if _, err := s.q.GetUserGroup(r.Context(), db.GetUserGroupParams{ID: ugid, TenantID: mu.TenantID}); err != nil {
			continue
		}
		_ = s.q.SetGroupShare(r.Context(), db.SetGroupShareParams{GroupID: g.ID, UserGroupID: ugid})
	}
	// People: same idea (only colleagues in the tenant; ignores sharing with oneself).
	_ = s.q.ClearGroupUserShares(r.Context(), g.ID)
	for _, raw := range req.UserIDs {
		uid, err := uuid.Parse(raw)
		if err != nil || uid == mu.ID {
			continue
		}
		if _, err := s.q.GetMailUserInTenant(r.Context(), db.GetMailUserInTenantParams{ID: uid, TenantID: mu.TenantID}); err != nil {
			continue
		}
		_ = s.q.SetGroupUserShare(r.Context(), db.SetGroupUserShareParams{GroupID: g.ID, UserID: uid})
	}
	s.writeGroupShares(w, r, g.ID)
}

func (s *Server) handleListGroupShares(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "contacts.invalid_id")
		return
	}
	// Checks group ownership before listing (without this, an id from another tenant would return
	// the sharing targets — audit M).
	if _, err := s.q.GetContactGroupOwned(r.Context(), db.GetContactGroupOwnedParams{ID: id, OwnerUserID: mu.ID}); err != nil {
		writeErr(w, http.StatusNotFound, "contacts.not_owner")
		return
	}
	s.writeGroupShares(w, r, id)
}

// writeGroupShares returns who the group is shared with: { teams: [...], users: [...] }.
func (s *Server) writeGroupShares(w http.ResponseWriter, r *http.Request, groupID uuid.UUID) {
	teams, _ := s.q.ListGroupShares(r.Context(), groupID)
	users, _ := s.q.ListGroupUserShares(r.Context(), groupID)
	tOut := make([]sharedRef, 0, len(teams))
	for _, t := range teams {
		tOut = append(tOut, sharedRef{ID: t.UserGroupID.String(), Name: t.Name})
	}
	uOut := make([]sharedRef, 0, len(users))
	for _, u := range users {
		uOut = append(uOut, sharedRef{ID: u.UserID.String(), Name: u.Name})
	}
	writeJSON(w, http.StatusOK, map[string]any{"teams": tOut, "users": uOut})
}

// handleShareTeams lists the tenant's teams (id+name) for the sharing PICKER. It does NOT require
// admin permission (unlike /groups): choosing who I share my own group with is mine to decide.
func (s *Server) handleShareTeams(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	rows, _ := s.q.ListTeamsForShare(r.Context(), mu.TenantID)
	out := make([]sharedRef, 0, len(rows))
	for _, t := range rows {
		out = append(out, sharedRef{ID: t.ID.String(), Name: t.Name})
	}
	writeJSON(w, http.StatusOK, out)
}

// handleListContactGroups returns the caller's own groups and the groups shared with them; a
// shared group comes with `shared: true` and its owner's name, and only its owner may change it.
func (s *Server) handleListContactGroups(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	groups, err := s.q.ListVisibleContactGroups(r.Context(), db.ListVisibleContactGroupsParams{UserID: mu.ID, TenantID: mu.TenantID})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "contacts.failed")
		return
	}
	writeJSON(w, http.StatusOK, orEmpty(groups))
}

// handleContactGroupEmails returns the emails of the group's contacts (distribution list). The group
// must be visible to the caller (own or shared with them); its contacts are the group owner's.
func (s *Server) handleContactGroupEmails(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "contacts.invalid_id")
		return
	}
	groups, err := s.q.ListVisibleContactGroups(r.Context(), db.ListVisibleContactGroupsParams{UserID: mu.ID, TenantID: mu.TenantID})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "contacts.failed")
		return
	}
	owner, found := visibleGroupOwner(groups, id)
	if !found {
		writeErr(w, http.StatusNotFound, "contacts.group_not_found")
		return
	}
	rows, err := s.q.ListContactGroupEmails(r.Context(), db.ListContactGroupEmailsParams{GroupID: id, OwnerUserID: owner})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "contacts.failed")
		return
	}
	writeJSON(w, http.StatusOK, orEmpty(rows))
}

// visibleGroupOwner returns the owner of the group with the given id among the visible groups.
func visibleGroupOwner(groups []db.ListVisibleContactGroupsRow, id uuid.UUID) (uuid.UUID, bool) {
	for _, g := range groups {
		if g.ID == id {
			return g.OwnerUserID, true
		}
	}
	return uuid.UUID{}, false
}

type groupReq struct {
	Name  string `json:"name"`
	Color string `json:"color"`
}

func (s *Server) handleCreateContactGroup(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	var req groupReq
	if !decode(w, r, &req) {
		return
	}
	if req.Name == "" {
		writeErr(w, http.StatusBadRequest, "contacts.group_name_required")
		return
	}
	if req.Color == "" {
		req.Color = "#116466"
	}
	g, err := s.q.CreateContactGroup(r.Context(), db.CreateContactGroupParams{
		TenantID: mu.TenantID, OwnerUserID: mu.ID, Name: req.Name, Color: req.Color,
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "contacts.group_failed")
		return
	}
	writeJSON(w, http.StatusCreated, g)
}

func (s *Server) handleUpdateContactGroup(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "contacts.invalid_id")
		return
	}
	var req groupReq
	if !decode(w, r, &req) {
		return
	}
	if req.Name == "" {
		writeErr(w, http.StatusBadRequest, "contacts.group_name_required")
		return
	}
	if req.Color == "" {
		req.Color = "#116466"
	}
	g, err := s.q.UpdateContactGroup(r.Context(), db.UpdateContactGroupParams{ID: id, OwnerUserID: mu.ID, Name: req.Name, Color: req.Color})
	if err != nil {
		writeErr(w, http.StatusNotFound, "contacts.not_found")
		return
	}
	writeJSON(w, http.StatusOK, g)
}

func (s *Server) handleDeleteContactGroup(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "contacts.invalid_id")
		return
	}
	if err := s.q.DeleteContactGroup(r.Context(), db.DeleteContactGroupParams{ID: id, OwnerUserID: mu.ID}); err != nil {
		writeErr(w, http.StatusInternalServerError, "contacts.group_failed")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
}
