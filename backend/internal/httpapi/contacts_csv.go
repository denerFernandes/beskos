package httpapi

import (
	"bytes"
	"encoding/csv"
	"strings"
)

// CSV contact import. Columns are matched by header name, so the file's column order doesn't
// matter. Besides the columns written by our own export (see csvHeader), the standard headers of
// Google Contacts ("First Name", "E-mail 1 - Value", "Phone 1 - Value", "Organization Name",
// "Labels") and Outlook ("E-mail Address", "Mobile Phone", "Business Phone", "Company",
// "Job Title", "Categories") are recognized.

// csvField is what one CSV column feeds in a contact.
type csvField int

const (
	csvIgnore csvField = iota
	csvName
	csvFirstName
	csvMiddleName
	csvLastName
	csvEmail
	csvPhone
	csvMobile
	csvCompany
	csvTitle
	csvNotes
	csvTags
)

// csvColumn is a recognized column; label is the index of its "- Label"/"- Type" sibling (Google
// phone columns), or -1.
type csvColumn struct {
	idx, label int
	field      csvField
}

// csvExactFields maps lower-cased header names to fields.
var csvExactFields = map[string]csvField{
	"name": csvName, "full name": csvName, "display name": csvName,
	"first name": csvFirstName, "given name": csvFirstName,
	"middle name": csvMiddleName, "additional name": csvMiddleName,
	"last name": csvLastName, "family name": csvLastName, "surname": csvLastName,
	"email": csvEmail, "e-mail": csvEmail, "extra_emails": csvEmail,
	"phone": csvPhone, "extra_phones": csvPhone,
	"mobile": csvMobile, "mobile phone": csvMobile, "cell phone": csvMobile, "cellphone": csvMobile,
	"company": csvCompany, "organization": csvCompany, "organization name": csvCompany, "organization 1 - name": csvCompany,
	"title": csvTitle, "job title": csvTitle, "organization title": csvTitle, "organization 1 - title": csvTitle,
	"notes": csvNotes, "note": csvNotes,
	"tags": csvTags, "categories": csvTags, "labels": csvTags, "group membership": csvTags,
}

// jobTitleHeaders mark a file in which "Title" is the honorific (Outlook: "Mr.", "Dr.").
var jobTitleHeaders = []string{"job title", "organization title", "organization 1 - title"}

// csvFieldFor classifies a lower-cased header, including the numbered Google and Outlook columns.
func csvFieldFor(h string) csvField {
	if f, ok := csvExactFields[h]; ok {
		return f
	}
	isEmail := strings.HasPrefix(h, "e-mail ") || strings.HasPrefix(h, "email ")
	switch {
	case isEmail && (strings.HasSuffix(h, " - value") || strings.HasSuffix(h, " address")):
		return csvEmail // "E-mail 1 - Value", "E-mail Address", "E-mail 2 Address"
	case strings.HasPrefix(h, "phone ") && strings.HasSuffix(h, " - value"):
		return csvPhone // "Phone 1 - Value"
	case strings.HasSuffix(h, " phone") || strings.HasSuffix(h, " phone 2"):
		return csvPhone // "Business Phone", "Home Phone 2", "Primary Phone"
	}
	return csvIgnore
}

// csvColumns classifies every header of the file.
func csvColumns(header []string) []csvColumn {
	lower := make([]string, len(header))
	pos := map[string]int{}
	for i, h := range header {
		lower[i] = strings.ToLower(strings.TrimSpace(h))
		pos[lower[i]] = i
	}
	honorificTitle := false
	for _, h := range jobTitleHeaders {
		if _, ok := pos[h]; ok {
			honorificTitle = true
		}
	}
	var cols []csvColumn
	for i, h := range lower {
		f := csvFieldFor(h)
		if f == csvIgnore || (h == "title" && honorificTitle) {
			continue
		}
		c := csvColumn{idx: i, label: -1, field: f}
		if base, ok := strings.CutSuffix(h, " - value"); ok && f == csvPhone {
			if j, ok := pos[base+" - label"]; ok {
				c.label = j
			} else if j, ok := pos[base+" - type"]; ok {
				c.label = j
			}
		}
		cols = append(cols, c)
	}
	return cols
}

// splitCSVValues splits a multi-value cell: ";" (our export, Outlook categories) and ":::"
// (Google).
func splitCSVValues(v string) []string {
	return strings.FieldsFunc(strings.ReplaceAll(v, ":::", ";"), func(r rune) bool { return r == ';' })
}

// isMobileLabel reports whether a Google phone label names a mobile number.
func isMobileLabel(l string) bool {
	l = strings.ToLower(l)
	return strings.Contains(l, "mobile") || strings.Contains(l, "cell")
}

// csvContact builds one contact from a record.
func csvContact(cols []csvColumn, rec []string) importedContact {
	cell := func(i int) string {
		if i >= 0 && i < len(rec) {
			return strings.TrimSpace(rec[i])
		}
		return ""
	}
	var c importedContact
	var first, middle, last string
	for _, col := range cols {
		v := cell(col.idx)
		if v == "" {
			continue
		}
		switch col.field {
		case csvName:
			c.Name = v
		case csvFirstName:
			first = v
		case csvMiddleName:
			middle = v
		case csvLastName:
			last = v
		case csvEmail:
			for _, e := range splitCSVValues(v) {
				c.addEmail(e)
			}
		case csvPhone, csvMobile:
			mobile := col.field == csvMobile || isMobileLabel(cell(col.label))
			for _, p := range splitCSVValues(v) {
				c.addPhoneKind(p, mobile)
			}
		case csvCompany:
			c.Company = firstNonEmpty(c.Company, v)
		case csvTitle:
			c.Title = firstNonEmpty(c.Title, v)
		case csvNotes:
			c.Notes = v
		case csvTags:
			for _, t := range splitCSVValues(v) {
				if t = strings.TrimSpace(t); !strings.HasPrefix(t, "* ") { // Google system labels
					c.Tags = appendUnique(c.Tags, t)
				}
			}
		}
	}
	c.structuredName = strings.Join(strings.Fields(first+" "+middle+" "+last), " ")
	c.finish()
	return c
}

// addPhoneKind sets the mobile number when the phone is a mobile one and none is set yet;
// otherwise it is added like any other phone.
func (c *importedContact) addPhoneKind(v string, mobile bool) {
	v = strings.TrimSpace(v)
	if mobile && c.Mobile == "" && v != "" && v != c.Phone {
		c.Mobile = v
		return
	}
	c.addPhone(v)
}

// firstNonEmpty returns a unless it is empty.
func firstNonEmpty(a, b string) string {
	if a != "" {
		return a
	}
	return b
}

// parseCSVContacts reads a CSV with a header row. A UTF-8 BOM is ignored and the delimiter
// (comma, semicolon or tab) is taken from the header line, so spreadsheet exports in any locale
// keep their columns apart.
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
	cols := csvColumns(records[0])
	out := make([]importedContact, 0, len(records)-1)
	for _, rec := range records[1:] {
		out = append(out, csvContact(cols, rec))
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
