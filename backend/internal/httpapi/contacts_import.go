package httpapi

import (
	"bytes"
	"encoding/csv"
	"encoding/json"
	"net/http"
	"strings"

	"github.com/beskosorg/beskos/backend/internal/db"
)

// Contact import/export in vCard 3.0 and CSV — the universal address-book formats (Google, Apple,
// and Outlook export/import both). Export writes every e-mail, phone and tag, and import reads them
// back, so an export followed by an import keeps them.

// listSep joins multi-value cells (secondary e-mails/phones, tags) in the CSV export.
const listSep = "; "

var utf8BOM = []byte("\xef\xbb\xbf")

// csvHeader is the column set written by the CSV export and recognized by the import.
var csvHeader = []string{"name", "email", "phone", "mobile", "company", "title", "notes", "extra_emails", "extra_phones", "tags"}

// handleExportContacts returns all of the owner's contacts as vCard (default) or CSV.
func (s *Server) handleExportContacts(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	rows, err := s.q.ListContacts(r.Context(), db.ListContactsParams{OwnerUserID: mu.ID, TenantID: mu.TenantID})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "contacts.failed")
		return
	}
	// Only the owner's own (don't export contacts seen through someone else's sharing).
	own := make([]vcardFields, 0, len(rows))
	for _, c := range rows {
		if c.OwnerUserID == mu.ID {
			own = append(own, vcardFields{
				Name: c.Name, Email: c.Email, Phone: c.Phone, Mobile: c.Mobile, Company: c.Company,
				Title: c.Title, Notes: c.Notes, ExtraEmails: c.ExtraEmails, ExtraPhones: c.ExtraPhones, Tags: c.Tags,
			})
		}
	}
	if r.URL.Query().Get("format") == "csv" {
		w.Header().Set("Content-Type", "text/csv; charset=utf-8")
		w.Header().Set("Content-Disposition", `attachment; filename="contacts.csv"`)
		cw := csv.NewWriter(w)
		_ = cw.Write(csvHeader)
		for _, c := range own {
			_ = cw.Write([]string{c.Name, c.Email, c.Phone, c.Mobile, c.Company, c.Title, c.Notes,
				strings.Join(c.ExtraEmails, listSep), strings.Join(c.ExtraPhones, listSep), strings.Join(c.Tags, listSep)})
		}
		cw.Flush()
		return
	}
	w.Header().Set("Content-Type", "text/vcard; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="contacts.vcf"`)
	var b bytes.Buffer
	for _, c := range own {
		writeVCard(&b, c)
	}
	_, _ = w.Write(b.Bytes())
}

// importedContact is one parsed entry of an imported file.
type importedContact struct {
	Name, Email, Phone, Mobile, Company, Title, Notes string
	ExtraEmails, ExtraPhones, Tags                    []string
	structuredName                                    string // vCard N, used when FN is missing
}

// addEmail sets the primary e-mail, or adds a secondary one, skipping blanks and repeats.
func (c *importedContact) addEmail(v string) {
	v = strings.TrimSpace(v)
	switch {
	case v == "" || strings.EqualFold(v, c.Email):
	case c.Email == "":
		c.Email = v
	default:
		c.ExtraEmails = appendUnique(c.ExtraEmails, v)
	}
}

// addPhone sets the primary phone, or adds a secondary one, skipping blanks and repeats.
func (c *importedContact) addPhone(v string) {
	v = strings.TrimSpace(v)
	switch {
	case v == "" || v == c.Phone || v == c.Mobile:
	case c.Phone == "":
		c.Phone = v
	default:
		c.ExtraPhones = appendUnique(c.ExtraPhones, v)
	}
}

// finish fills the name from the structured name when the display name is missing.
func (c *importedContact) finish() {
	if strings.TrimSpace(c.Name) == "" {
		c.Name = c.structuredName
	}
}

// appendUnique appends v unless it is blank or already present (case-insensitive).
func appendUnique(list []string, v string) []string {
	v = strings.TrimSpace(v)
	if v == "" {
		return list
	}
	for _, x := range list {
		if strings.EqualFold(x, v) {
			return list
		}
	}
	return append(list, v)
}

// orEmptyList turns nil into an empty list (the database columns are NOT NULL arrays).
func orEmptyList(v []string) []string {
	if v == nil {
		return []string{}
	}
	return v
}

// handleImportContacts receives a file (multipart "file") in vCard or CSV and creates the contacts.
// Dedup by email (doesn't recreate a contact whose email already exists in the owner's address
// book). Returns the totals.
func (s *Server) handleImportContacts(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	file, header, err := r.FormFile("file")
	if err != nil {
		writeErr(w, http.StatusBadRequest, "contacts.import_no_file")
		return
	}
	defer file.Close()
	data := make([]byte, 0, header.Size)
	buf := bytes.NewBuffer(data)
	if _, err := buf.ReadFrom(file); err != nil {
		writeErr(w, http.StatusBadRequest, "contacts.import_failed")
		return
	}
	var list []importedContact
	if strings.HasSuffix(strings.ToLower(header.Filename), ".csv") {
		list, err = parseCSVContacts(buf.Bytes())
	} else {
		list = parseVCards(buf.Bytes())
	}
	if err != nil {
		writeErr(w, http.StatusBadRequest, "contacts.import_failed")
		return
	}
	// Dedup: by email when there is one, otherwise by name (contacts without an email, like
	// companies, would otherwise re-import every time). The key is lowercased to match differences
	// that are only in casing.
	dedupKey := func(name, email string) string {
		if email != "" {
			return "e:" + strings.ToLower(email)
		}
		return "n:" + strings.ToLower(strings.TrimSpace(name))
	}
	existing := map[string]bool{}
	if rows, err := s.q.ListContacts(r.Context(), db.ListContactsParams{OwnerUserID: mu.ID, TenantID: mu.TenantID}); err == nil {
		for _, c := range rows {
			if c.OwnerUserID == mu.ID {
				existing[dedupKey(c.Name, c.Email)] = true
			}
		}
	}
	imported, skipped := 0, 0
	for _, ic := range list {
		if strings.TrimSpace(ic.Name) == "" && ic.Email == "" {
			continue
		}
		if ic.Name == "" {
			ic.Name = ic.Email // no FN: uses the email as the name
		}
		key := dedupKey(ic.Name, ic.Email)
		if existing[key] {
			skipped++
			continue
		}
		if _, err := s.q.CreateContact(r.Context(), db.CreateContactParams{
			TenantID: mu.TenantID, OwnerUserID: mu.ID, Kind: "person", Name: strings.TrimSpace(ic.Name),
			Email: ic.Email, Phone: ic.Phone, Company: ic.Company, Notes: ic.Notes, Title: ic.Title,
			Tags: []string{}, ExtraEmails: []string{}, ExtraPhones: []string{},
			AllowPhone: true, AllowEmail: true, CustomFields: json.RawMessage("{}"), // jsonb NOT NULL
		}); err != nil {
			continue
		}
		existing[key] = true
		imported++
	}
	writeJSON(w, http.StatusOK, map[string]int{"imported": imported, "skipped": skipped})
}

// parseCSVContacts reads a CSV with a header and maps known columns (see csvHeader) by name —
// column order doesn't matter. A UTF-8 BOM is ignored and the delimiter (comma, semicolon or tab)
// is taken from the header line, so spreadsheet exports in any locale keep their columns apart.
func parseCSVContacts(data []byte) ([]importedContact, error) {
	data = bytes.TrimPrefix(data, utf8BOM)
	cr := csv.NewReader(bytes.NewReader(data))
	cr.Comma = csvDelimiter(data)
	cr.FieldsPerRecord = -1 // rows with a variable number of fields don't break
	cr.LazyQuotes = true
	records, err := cr.ReadAll()
	if err != nil {
		return nil, err
	}
	if len(records) == 0 {
		return nil, nil
	}
	col := map[string]int{}
	for i, h := range records[0] {
		col[strings.ToLower(strings.TrimSpace(h))] = i
	}
	at := func(rec []string, key string) string {
		if i, ok := col[key]; ok && i < len(rec) {
			return strings.TrimSpace(rec[i])
		}
		return ""
	}
	list := func(rec []string, key string) []string {
		var out []string
		for _, v := range strings.Split(at(rec, key), ";") {
			out = appendUnique(out, v)
		}
		return out
	}
	out := make([]importedContact, 0, len(records)-1)
	for _, rec := range records[1:] {
		out = append(out, importedContact{
			Name: at(rec, "name"), Email: at(rec, "email"), Phone: at(rec, "phone"), Mobile: at(rec, "mobile"),
			Company: at(rec, "company"), Title: at(rec, "title"), Notes: at(rec, "notes"),
			ExtraEmails: list(rec, "extra_emails"), ExtraPhones: list(rec, "extra_phones"), Tags: list(rec, "tags"),
		})
	}
	return out, nil
}

// csvDelimiter picks the separator that occurs most often in the header line (comma by default).
func csvDelimiter(data []byte) rune {
	line := data
	if i := bytes.IndexByte(data, '\n'); i >= 0 {
		line = data[:i]
	}
	best, n := ',', bytes.Count(line, []byte{','})
	for _, d := range []rune{';', '\t'} {
		if c := bytes.Count(line, []byte{byte(d)}); c > n {
			best, n = d, c
		}
	}
	return best
}

// handleContactVCard returns ONE contact as vCard 3.0 — the webmail uses this to attach the card
// to an email ("send contact"). Scoped by contactOr404 (tenant + owner/sharing), like the rest.
func (s *Server) handleContactVCard(w http.ResponseWriter, r *http.Request) {
	c, ok := s.contactOr404(w, r)
	if !ok {
		return
	}
	var b bytes.Buffer
	writeVCard(&b, vcardFields{
		Name: c.Name, Email: c.Email, Phone: c.Phone, Mobile: c.Mobile, Company: c.Company, Title: c.Title,
		Notes: c.Notes, ExtraEmails: c.ExtraEmails, ExtraPhones: c.ExtraPhones, Tags: c.Tags,
	})
	w.Header().Set("Content-Type", "text/vcard; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="`+vcardFilename(c.Name)+`"`)
	_, _ = w.Write(b.Bytes())
}

// vcardFilename generates a safe filename from the contact's name (not accent-stripping, e.g.
// "Zoe Doe" -> "Zoe-Doe.vcf"; we keep it simple: swaps whatever doesn't fit for "-").
func vcardFilename(name string) string {
	name = strings.TrimSpace(name)
	if name == "" {
		return "contact.vcf"
	}
	safe := strings.Map(func(r rune) rune {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9', r == '-', r == '_':
			return r
		case r == ' ':
			return '-'
		default:
			return -1
		}
	}, name)
	if safe == "" {
		safe = "contact"
	}
	return safe + ".vcf"
}
