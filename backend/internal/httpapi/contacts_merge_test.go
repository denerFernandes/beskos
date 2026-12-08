package httpapi

import (
	"encoding/json"
	"reflect"
	"testing"

	"github.com/beskosorg/beskos/backend/internal/db"
)

func TestMergedContactKeepsDuplicateAddresses(t *testing.T) {
	keep := db.GetContactRow{
		Name: "Ana", Email: "a@x.com", Phone: "111", Title: "CEO",
		ExtraEmails: []string{"old@x.com"}, ExtraPhones: []string{}, Tags: []string{"vip"},
		CustomFields: json.RawMessage(`{"Site":"x.com"}`),
	}
	dup := db.GetContactRow{
		Name: "Ana B", Email: "b@y.com", Phone: "222", Mobile: "333", Title: "Founder", Notes: "met at fair",
		ExtraEmails: []string{"A@x.com", "c@z.com"}, ExtraPhones: []string{"111"}, Tags: []string{"vip", "lead"},
		CustomFields: json.RawMessage(`{"Site":"y.com","City":"Rio"}`),
	}
	got := mergedContact(keep, dup)
	if got.Email != "a@x.com" || got.Phone != "111" || got.Mobile != "333" || got.Title != "CEO" {
		t.Fatalf("primary fields = %q %q %q %q", got.Email, got.Phone, got.Mobile, got.Title)
	}
	if want := []string{"old@x.com", "b@y.com", "c@z.com"}; !reflect.DeepEqual(got.ExtraEmails, want) {
		t.Fatalf("extra emails = %v, want %v", got.ExtraEmails, want)
	}
	if want := []string{"222"}; !reflect.DeepEqual(got.ExtraPhones, want) {
		t.Fatalf("extra phones = %v, want %v", got.ExtraPhones, want)
	}
	if want := []string{"vip", "lead"}; !reflect.DeepEqual(got.Tags, want) {
		t.Fatalf("tags = %v", got.Tags)
	}
	if got.Notes != "met at fair" {
		t.Fatalf("notes = %q", got.Notes)
	}
	var cf map[string]string
	if err := json.Unmarshal(got.CustomFields, &cf); err != nil {
		t.Fatal(err)
	}
	want := map[string]string{"Site": "x.com", "Site (2)": "y.com", "City": "Rio"}
	if !reflect.DeepEqual(cf, want) {
		t.Fatalf("custom fields = %v, want %v", cf, want)
	}
}

func TestMergedContactFillsBlanks(t *testing.T) {
	keep := db.GetContactRow{Name: "Ana", CustomFields: json.RawMessage(`{}`)}
	dup := db.GetContactRow{Email: "b@y.com", Phone: "222", CustomFields: json.RawMessage(`{}`)}
	got := mergedContact(keep, dup)
	if got.Email != "b@y.com" || got.Phone != "222" {
		t.Fatalf("blanks not filled: %q %q", got.Email, got.Phone)
	}
	if len(got.ExtraEmails) != 0 || len(got.ExtraPhones) != 0 {
		t.Fatalf("primary values duplicated into extras: %v %v", got.ExtraEmails, got.ExtraPhones)
	}
	if string(got.CustomFields) != "{}" {
		t.Fatalf("custom fields = %s", got.CustomFields)
	}
}
