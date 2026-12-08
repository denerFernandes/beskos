package httpapi

import (
	"reflect"
	"testing"
)

func TestParseCSVContactsGoogle(t *testing.T) {
	data := []byte("First Name,Middle Name,Last Name,Organization Name,Organization Title,Notes,Labels," +
		"E-mail 1 - Label,E-mail 1 - Value,E-mail 2 - Label,E-mail 2 - Value," +
		"Phone 1 - Label,Phone 1 - Value,Phone 2 - Label,Phone 2 - Value\n" +
		"Ana,,Silva,Acme,CEO,hello,* myContacts ::: Friends,Work,ana@x.com ::: ana2@x.com,Home,ana3@x.com," +
		"Work,111,Mobile,999\n")
	got, err := parseCSVContacts(data)
	if err != nil || len(got) != 1 {
		t.Fatalf("parse: %v %+v", err, got)
	}
	c := got[0]
	if c.Name != "Ana Silva" || c.Company != "Acme" || c.Title != "CEO" || c.Notes != "hello" {
		t.Fatalf("scalars: %+v", c)
	}
	if c.Email != "ana@x.com" || !reflect.DeepEqual(c.ExtraEmails, []string{"ana2@x.com", "ana3@x.com"}) {
		t.Fatalf("emails: %q %v", c.Email, c.ExtraEmails)
	}
	if c.Phone != "111" || c.Mobile != "999" || len(c.ExtraPhones) != 0 {
		t.Fatalf("phones: %q %q %v", c.Phone, c.Mobile, c.ExtraPhones)
	}
	if !reflect.DeepEqual(c.Tags, []string{"Friends"}) {
		t.Fatalf("tags: %v", c.Tags)
	}
}

func TestParseCSVContactsGoogleLegacy(t *testing.T) {
	data := []byte("Name,Given Name,Family Name,Group Membership,E-mail 1 - Type,E-mail 1 - Value," +
		"Phone 1 - Type,Phone 1 - Value,Organization 1 - Name,Organization 1 - Title\n" +
		"Bruno Costa,Bruno,Costa,* myContacts,* Work,bruno@x.com,Mobile,888,Beta,CTO\n")
	got, err := parseCSVContacts(data)
	if err != nil || len(got) != 1 {
		t.Fatalf("parse: %v %+v", err, got)
	}
	c := got[0]
	if c.Name != "Bruno Costa" || c.Email != "bruno@x.com" || c.Mobile != "888" || c.Company != "Beta" ||
		c.Title != "CTO" || len(c.Tags) != 0 {
		t.Fatalf("got %+v", c)
	}
}

func TestParseCSVContactsOutlook(t *testing.T) {
	data := []byte("First Name,Middle Name,Last Name,Title,Company,Job Title,Business Phone,Mobile Phone," +
		"Home Phone,E-mail Address,E-mail Display Name,E-mail 2 Address,Notes,Categories\n" +
		"Carla,,Jones,Ms.,Gamma,Director,222,777,333,carla@x.com,Carla Jones (carla@x.com),c2@x.com,n,VIP;Clients\n")
	got, err := parseCSVContacts(data)
	if err != nil || len(got) != 1 {
		t.Fatalf("parse: %v %+v", err, got)
	}
	c := got[0]
	if c.Name != "Carla Jones" || c.Title != "Director" || c.Company != "Gamma" || c.Notes != "n" {
		t.Fatalf("scalars: %+v", c)
	}
	if c.Email != "carla@x.com" || !reflect.DeepEqual(c.ExtraEmails, []string{"c2@x.com"}) {
		t.Fatalf("emails: %q %v", c.Email, c.ExtraEmails)
	}
	if c.Phone != "222" || c.Mobile != "777" || !reflect.DeepEqual(c.ExtraPhones, []string{"333"}) {
		t.Fatalf("phones: %q %q %v", c.Phone, c.Mobile, c.ExtraPhones)
	}
	if !reflect.DeepEqual(c.Tags, []string{"VIP", "Clients"}) {
		t.Fatalf("tags: %v", c.Tags)
	}
}
