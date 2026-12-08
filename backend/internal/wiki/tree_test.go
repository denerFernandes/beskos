package wiki

import (
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/beskosorg/beskos/backend/internal/db"
)

func parentRef(id uuid.UUID) pgtype.UUID { return pgtype.UUID{Bytes: id, Valid: true} }

func TestBuildTreeBreaksCycles(t *testing.T) {
	a, b, c := uuid.New(), uuid.New(), uuid.New()
	pages := []db.WikiPage{
		{ID: a, Title: "A", ParentID: parentRef(b)},
		{ID: b, Title: "B", ParentID: parentRef(a)},
		{ID: c, Title: "C", ParentID: parentRef(a)},
	}
	tree := buildTree(pages)
	count := 0
	var walk func(ns []*TreeNode, depth int)
	walk = func(ns []*TreeNode, depth int) {
		if depth > 10 {
			t.Fatal("tree contains a cycle")
		}
		for _, n := range ns {
			count++
			walk(n.Children, depth+1)
		}
	}
	walk(tree, 0)
	if count != 3 {
		t.Fatalf("every page must appear exactly once, got %d nodes", count)
	}
}

func TestVisiblePages(t *testing.T) {
	pub, draft, other := uuid.New(), uuid.New(), uuid.New()
	pages := []db.WikiPage{
		{ID: pub, Status: "published"},
		{ID: draft, Status: "draft"},
		{ID: other, Status: "published"},
	}
	ids := func(ps []db.WikiPage) map[uuid.UUID]bool {
		m := map[uuid.UUID]bool{}
		for _, p := range ps {
			m[p.ID] = true
		}
		return m
	}
	// Page-only grantee: sees only the granted published page.
	got := ids(visiblePages(pages, RoleNone, map[uuid.UUID]int{pub: RoleViewer, draft: RoleViewer}))
	if !got[pub] || got[draft] || got[other] || len(got) != 1 {
		t.Fatalf("page-only viewer: %v", got)
	}
	// Editor grant on a draft makes it visible.
	got = ids(visiblePages(pages, RoleNone, map[uuid.UUID]int{draft: RoleEditor}))
	if !got[draft] || len(got) != 1 {
		t.Fatalf("page-only editor on draft: %v", got)
	}
	// Space viewer sees all published pages, not drafts.
	got = ids(visiblePages(pages, RoleViewer, nil))
	if !got[pub] || !got[other] || got[draft] {
		t.Fatalf("space viewer: %v", got)
	}
	// Space editor sees everything.
	if n := len(visiblePages(pages, RoleEditor, nil)); n != 3 {
		t.Fatalf("space editor: want 3, got %d", n)
	}
}

func TestCheckMoveParent(t *testing.T) {
	root, child, grand, sibling := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	pages := []db.WikiPage{
		{ID: root},
		{ID: child, ParentID: parentRef(root)},
		{ID: grand, ParentID: parentRef(child)},
		{ID: sibling},
	}
	if err := checkMoveParent(pages, root, grand); err != ErrInvalid {
		t.Errorf("moving under a descendant: want ErrInvalid, got %v", err)
	}
	if err := checkMoveParent(pages, root, root); err != ErrInvalid {
		t.Errorf("moving under itself: want ErrInvalid, got %v", err)
	}
	if err := checkMoveParent(pages, root, uuid.New()); err != ErrInvalid {
		t.Errorf("parent outside the space: want ErrInvalid, got %v", err)
	}
	if err := checkMoveParent(pages, grand, sibling); err != nil {
		t.Errorf("valid move: %v", err)
	}
}

func TestDeriveBlockNoteMediaAndExternalLinks(t *testing.T) {
	doc := `[
	 {"type":"file","props":{"url":"https://x.test/a.pdf","name":"a<b>.pdf"},"content":null,"children":[]},
	 {"type":"video","props":{"url":"https://x.test/v.mp4","name":"v.mp4"},"content":null,"children":[]},
	 {"type":"audio","props":{"url":"javascript:alert(1)","name":"bad"},"content":null,"children":[]},
	 {"type":"paragraph","props":{},"content":[
	   {"type":"link","href":"https://ext.test","content":[{"type":"text","text":"ext","styles":{}}]},
	   {"type":"link","href":"/mail/wiki/x","content":[{"type":"text","text":"in","styles":{}}]}
	 ],"children":[]}
	]`
	_, html := derive([]byte(doc))
	for _, want := range []string{
		`<a href="https://x.test/a.pdf" target="_blank" rel="noopener noreferrer nofollow">a&lt;b&gt;.pdf</a>`,
		`<video controls preload="metadata" src="https://x.test/v.mp4"></video>`,
		`<a href="https://ext.test" target="_blank"`,
		`<a href="/mail/wiki/x" rel="noopener nofollow">`,
	} {
		if !strings.Contains(html, want) {
			t.Errorf("html missing %q in %q", want, html)
		}
	}
	if strings.Contains(html, "javascript:") || strings.Contains(html, "<audio") {
		t.Errorf("unsafe media URL rendered: %q", html)
	}
}
