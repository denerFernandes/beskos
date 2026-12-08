package wiki

import (
	"context"

	"github.com/google/uuid"

	"github.com/beskosorg/beskos/backend/internal/db"
)

// TreeNode is a lightweight sidebar node (no bodies) built from the flat page list.
type TreeNode struct {
	ID       uuid.UUID   `json:"id"`
	ParentID *uuid.UUID  `json:"parent_id"`
	Title    string      `json:"title"`
	Slug     string      `json:"slug"`
	Position int32       `json:"position"`
	Status   string      `json:"status"`
	Children []*TreeNode `json:"children"`
}

// Tree returns the pages of a space the caller can open. A page is listed when the caller's
// effective role on it (the higher of the space role and the page's own grants) is at least
// viewer for a published page, or at least editor for a draft. Someone with grants only on some
// pages sees just those pages. No visible page and no space role means the space is not found.
func (s *Service) Tree(ctx context.Context, tenantID, userID, spaceID uuid.UUID) ([]*TreeNode, error) {
	spaceRole, err := s.spaceRole(ctx, tenantID, userID, spaceID)
	if err != nil {
		return nil, err
	}
	ranks, err := s.q.ListWikiPageGrantRanks(ctx, db.ListWikiPageGrantRanksParams{
		TenantID: tenantID, SpaceID: spaceID, UserID: userID,
	})
	if err != nil {
		return nil, err
	}
	if spaceRole <= RoleNone && len(ranks) == 0 {
		return nil, ErrNotFound
	}
	pageRank := make(map[uuid.UUID]int, len(ranks))
	for _, r := range ranks {
		pageRank[r.PageID] = int(r.RoleRank)
	}
	pages, err := s.q.ListWikiPages(ctx, db.ListWikiPagesParams{
		TenantID: tenantID, SpaceID: spaceID, IncludeDrafts: true,
	})
	if err != nil {
		return nil, err
	}
	return buildTree(visiblePages(pages, spaceRole, pageRank)), nil
}

// visiblePages keeps the pages the caller may open, given the space role and per-page grant ranks.
func visiblePages(pages []db.WikiPage, spaceRole int, pageRank map[uuid.UUID]int) []db.WikiPage {
	out := make([]db.WikiPage, 0, len(pages))
	for _, p := range pages {
		role := max(spaceRole, pageRank[p.ID])
		need := RoleViewer
		if p.Status == "draft" {
			need = RoleEditor
		}
		if role >= need {
			out = append(out, p)
		}
	}
	return out
}

// buildTree nests a flat, position-ordered page list into a parent/child tree. A page whose parent
// is not in the list, or whose parent chain loops back to it, is placed at the root, so every page
// appears exactly once and the result never contains a cycle.
func buildTree(pages []db.WikiPage) []*TreeNode {
	nodes := make(map[uuid.UUID]*TreeNode, len(pages))
	for _, p := range pages {
		nodes[p.ID] = &TreeNode{
			ID: p.ID, ParentID: uuidPtr(p.ParentID), Title: p.Title, Slug: p.Slug,
			Position: p.Position, Status: p.Status, Children: []*TreeNode{},
		}
	}
	roots := []*TreeNode{}
	for _, p := range pages { // SQL already orders by (position, title)
		n := nodes[p.ID]
		if parent := n.ParentID; parent != nil {
			if pn, ok := nodes[*parent]; ok && !chainReaches(nodes, pn, n.ID) {
				pn.Children = append(pn.Children, n)
				continue
			}
		}
		roots = append(roots, n)
	}
	return roots
}

// chainReaches reports whether walking up the parent chain from start reaches target.
func chainReaches(nodes map[uuid.UUID]*TreeNode, start *TreeNode, target uuid.UUID) bool {
	seen := map[uuid.UUID]bool{}
	for n := start; n != nil; {
		if n.ID == target {
			return true
		}
		if seen[n.ID] || n.ParentID == nil {
			return false
		}
		seen[n.ID] = true
		n = nodes[*n.ParentID]
	}
	return false
}

// validateMoveParent checks that parent (nil = root) is a page of the same space as pageID and is
// neither the page itself nor one of its descendants.
func (s *Service) validateMoveParent(ctx context.Context, tenantID, pageID uuid.UUID, parent *uuid.UUID) error {
	if parent == nil {
		return nil
	}
	if *parent == pageID {
		return ErrInvalid
	}
	page, err := s.q.GetWikiPage(ctx, db.GetWikiPageParams{ID: pageID, TenantID: tenantID})
	if err != nil {
		return ErrNotFound
	}
	pages, err := s.q.ListWikiPages(ctx, db.ListWikiPagesParams{
		TenantID: tenantID, SpaceID: page.SpaceID, IncludeDrafts: true,
	})
	if err != nil {
		return err
	}
	return checkMoveParent(pages, pageID, *parent)
}

// checkMoveParent validates a new parent against the space's page list: it must exist in the list
// and its ancestor chain must not contain pageID.
func checkMoveParent(pages []db.WikiPage, pageID, parent uuid.UUID) error {
	parentOf := make(map[uuid.UUID]*uuid.UUID, len(pages))
	for _, p := range pages {
		parentOf[p.ID] = uuidPtr(p.ParentID)
	}
	if _, ok := parentOf[parent]; !ok {
		return ErrInvalid
	}
	seen := map[uuid.UUID]bool{}
	for cur := &parent; cur != nil; cur = parentOf[*cur] {
		if *cur == pageID || seen[*cur] {
			return ErrInvalid
		}
		seen[*cur] = true
	}
	return nil
}
