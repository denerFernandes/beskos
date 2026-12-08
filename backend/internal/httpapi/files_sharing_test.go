package httpapi

import (
	"testing"

	"github.com/beskosorg/beskos/backend/internal/db"
)

func TestNormalizePrincipal(t *testing.T) {
	cases := map[string]string{
		"  Ana@Example.COM ": "ana@example.com",
		"@org":               "@org",
		"":                   "",
	}
	for in, want := range cases {
		if got := normalizePrincipal(in); got != want {
			t.Errorf("normalizePrincipal(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestShareAccessIgnoresLetterCase(t *testing.T) {
	shares := []db.StorageShare{{Principal: "Ana@Example.com", Level: "editor"}}
	canWrite, has := shareAccess(shares, "ana@example.com")
	if !has || !canWrite {
		t.Fatalf("shareAccess = (%v, %v), want editor access", canWrite, has)
	}
	if _, has := shareAccess(shares, "bob@example.com"); has {
		t.Fatal("another address must not match")
	}
}
