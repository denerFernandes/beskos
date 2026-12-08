package httpapi

import (
	"bytes"
	"reflect"
	"testing"
)

func TestParseCSVContactsBOMAndSemicolon(t *testing.T) {
	data := []byte("\xef\xbb\xbfname;email;phone\nAna;ana@x.com;111\n")
	got, err := parseCSVContacts(data)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || got[0].Name != "Ana" || got[0].Email != "ana@x.com" || got[0].Phone != "111" {
		t.Fatalf("got %+v", got)
	}
}

func TestCSVExportImportRoundTrip(t *testing.T) {
	var b bytes.Buffer
	in := vcardFields{
		Name: "Ana", Email: "a@x.com", Phone: "1", Mobile: "2", Company: "Acme", Title: "CEO", Notes: "n",
		ExtraEmails: []string{"b@x.com", "c@x.com"}, ExtraPhones: []string{"3"}, Tags: []string{"vip", "lead"},
	}
	b.WriteString("name,email,phone,mobile,company,title,notes,extra_emails,extra_phones,tags\n")
	b.WriteString(`Ana,a@x.com,1,2,Acme,CEO,n,b@x.com; c@x.com,3,vip; lead` + "\n")
	got, err := parseCSVContacts(b.Bytes())
	if err != nil || len(got) != 1 {
		t.Fatalf("parse: %v %+v", err, got)
	}
	c := got[0]
	if c.Mobile != in.Mobile || !reflect.DeepEqual(c.ExtraEmails, in.ExtraEmails) ||
		!reflect.DeepEqual(c.ExtraPhones, in.ExtraPhones) || !reflect.DeepEqual(c.Tags, in.Tags) {
		t.Fatalf("round trip lost data: %+v", c)
	}
}

func TestVCardRoundTrip(t *testing.T) {
	in := vcardFields{
		Name: "Ana, Jr.", Email: "a@x.com", Phone: "1", Mobile: "2", Company: "Acme; Ltd", Title: "CEO",
		Notes: "line1\nline2", ExtraEmails: []string{"b@x.com"}, ExtraPhones: []string{"3"}, Tags: []string{"vip", "a,b"},
	}
	var b bytes.Buffer
	writeVCard(&b, in)
	got := parseVCards(b.Bytes())
	if len(got) != 1 {
		t.Fatalf("got %d cards", len(got))
	}
	c := got[0]
	if c.Name != in.Name || c.Email != in.Email || c.Phone != in.Phone || c.Mobile != in.Mobile ||
		c.Title != in.Title || c.Notes != in.Notes || c.Company != in.Company {
		t.Fatalf("scalars: %+v", c)
	}
	if !reflect.DeepEqual(c.ExtraEmails, in.ExtraEmails) || !reflect.DeepEqual(c.ExtraPhones, in.ExtraPhones) ||
		!reflect.DeepEqual(c.Tags, in.Tags) {
		t.Fatalf("lists: %+v", c)
	}
}

func TestParseVCardsCommonVariants(t *testing.T) {
	data := []byte("BEGIN:VCARD\r\nVERSION:2.1\r\n" +
		"N;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:Zo=C3=AB;Ana;;;\r\n" +
		"NOTE;ENCODING=QUOTED-PRINTABLE:na=C3=AFve and =\r\nsoft\r\n" +
		"item1.EMAIL;type=INTERNET:one@x.com\r\n" +
		"item2.EMAIL;type=INTERNET:two@x.com\r\n" +
		"TEL;TYPE=CELL:999\r\nTEL;TYPE=WORK:111\r\nTEL:222\r\n" +
		"ORG:Acme;Sales\r\n" +
		"END:VCARD\r\n")
	got := parseVCards(data)
	if len(got) != 1 {
		t.Fatalf("got %d cards", len(got))
	}
	c := got[0]
	if c.Name != "Ana Zo\u00eb" {
		t.Fatalf("name = %q", c.Name)
	}
	if c.Notes != "na\u00efve and soft" {
		t.Fatalf("notes = %q", c.Notes)
	}
	if c.Email != "one@x.com" || !reflect.DeepEqual(c.ExtraEmails, []string{"two@x.com"}) {
		t.Fatalf("emails = %q %v", c.Email, c.ExtraEmails)
	}
	if c.Mobile != "999" || c.Phone != "111" || !reflect.DeepEqual(c.ExtraPhones, []string{"222"}) {
		t.Fatalf("phones = %q %q %v", c.Mobile, c.Phone, c.ExtraPhones)
	}
	if c.Company != "Acme, Sales" {
		t.Fatalf("company = %q", c.Company)
	}
}
