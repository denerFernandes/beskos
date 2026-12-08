package httpapi

import (
	"bufio"
	"bytes"
	"fmt"
	"strings"
)

// vCard serialization and parsing for contact import/export.

// vcardFields are the fields serialized into vCard, independent of the row type (list, get…).
type vcardFields struct {
	Name, Email, Phone, Mobile, Company, Title, Notes string
	ExtraEmails, ExtraPhones, Tags                    []string
}

func vcardEscape(s string) string {
	s = strings.ReplaceAll(s, "\\", "\\\\")
	s = strings.ReplaceAll(s, "\n", "\\n")
	s = strings.ReplaceAll(s, ",", "\\,")
	s = strings.ReplaceAll(s, ";", "\\;")
	return s
}

// writeVCard serializes a contact as vCard 3.0. Escapes comma/semicolon/line-break per the RFC.
func writeVCard(b *bytes.Buffer, c vcardFields) {
	b.WriteString("BEGIN:VCARD\r\nVERSION:3.0\r\n")
	fmt.Fprintf(b, "FN:%s\r\n", vcardEscape(c.Name))
	if c.Email != "" {
		fmt.Fprintf(b, "EMAIL;TYPE=INTERNET,PREF:%s\r\n", vcardEscape(c.Email))
	}
	for _, e := range c.ExtraEmails {
		fmt.Fprintf(b, "EMAIL;TYPE=INTERNET:%s\r\n", vcardEscape(e))
	}
	if c.Phone != "" {
		fmt.Fprintf(b, "TEL;TYPE=VOICE:%s\r\n", vcardEscape(c.Phone))
	}
	if c.Mobile != "" {
		fmt.Fprintf(b, "TEL;TYPE=CELL:%s\r\n", vcardEscape(c.Mobile))
	}
	for _, p := range c.ExtraPhones {
		fmt.Fprintf(b, "TEL:%s\r\n", vcardEscape(p))
	}
	if c.Company != "" {
		fmt.Fprintf(b, "ORG:%s\r\n", vcardEscape(c.Company))
	}
	if c.Title != "" {
		fmt.Fprintf(b, "TITLE:%s\r\n", vcardEscape(c.Title))
	}
	if len(c.Tags) > 0 {
		esc := make([]string, len(c.Tags))
		for i, t := range c.Tags {
			esc[i] = vcardEscape(t)
		}
		fmt.Fprintf(b, "CATEGORIES:%s\r\n", strings.Join(esc, ","))
	}
	if c.Notes != "" {
		fmt.Fprintf(b, "NOTE:%s\r\n", vcardEscape(c.Notes))
	}
	b.WriteString("END:VCARD\r\n")
}

// parseVCards reads one or several VCARDs and extracts the fields the model supports. Unfolds
// lines (a continuation starts with a space/tab) and joins quoted-printable soft line breaks
// (a line ending in "=").
func parseVCards(data []byte) []importedContact {
	var out []importedContact
	var cur *importedContact
	sc := bufio.NewScanner(bytes.NewReader(bytes.TrimPrefix(data, utf8BOM)))
	sc.Buffer(make([]byte, 0, 64*1024), 1024*1024)
	var logical string
	flush := func(line string) {
		if line == "" {
			return
		}
		up := strings.ToUpper(strings.TrimSpace(line))
		switch {
		case up == "BEGIN:VCARD":
			cur = &importedContact{}
		case up == "END:VCARD":
			if cur != nil {
				cur.finish()
				out = append(out, *cur)
				cur = nil
			}
		case cur != nil:
			applyVCardLine(cur, line)
		}
	}
	for sc.Scan() {
		raw := strings.TrimRight(sc.Text(), "\r")
		if len(raw) > 0 && (raw[0] == ' ' || raw[0] == '\t') { // folded continuation
			logical += raw[1:]
			continue
		}
		if isQPSoftBreak(logical) { // quoted-printable value continued on this line
			logical = logical[:len(logical)-1] + raw
			continue
		}
		flush(logical)
		logical = raw
	}
	flush(logical)
	return out
}

// isQPSoftBreak reports whether a property line is quoted-printable and ends in a soft break.
func isQPSoftBreak(line string) bool {
	colon := strings.IndexByte(line, ':')
	return colon > 0 && strings.HasSuffix(line, "=") &&
		strings.Contains(strings.ToUpper(line[:colon]), "QUOTED-PRINTABLE")
}

// applyVCardLine maps one property onto the contact. Group prefixes ("item1.EMAIL") are dropped;
// every e-mail and phone is kept (the first as primary, the rest as secondary); TEL with
// TYPE=CELL is the mobile.
func applyVCardLine(c *importedContact, line string) {
	colon := strings.IndexByte(line, ':')
	if colon < 0 {
		return
	}
	head, rawValue := strings.ToUpper(line[:colon]), line[colon+1:]
	prop, params := head, ""
	if i := strings.IndexByte(head, ';'); i >= 0 {
		prop, params = head[:i], head[i:]
	}
	if i := strings.LastIndexByte(prop, '.'); i >= 0 {
		prop = prop[i+1:]
	}
	if strings.Contains(params, "QUOTED-PRINTABLE") {
		rawValue = decodeQP(rawValue)
	}
	value := strings.TrimSpace(unescapeVCard(rawValue))
	switch prop {
	case "FN":
		c.Name = value
	case "N":
		c.structuredName = structuredName(rawValue)
	case "EMAIL":
		c.addEmail(value)
	case "TEL":
		if strings.Contains(params, "CELL") && c.Mobile == "" {
			c.Mobile = value
		} else {
			c.addPhone(value)
		}
	case "ORG":
		var units []string // ORG is "Company;Department;…"
		for _, u := range splitVCardList(rawValue, ';') {
			if u != "" {
				units = append(units, u)
			}
		}
		c.Company = strings.Join(units, ", ")
	case "TITLE":
		c.Title = value
	case "NOTE":
		c.Notes = value
	case "CATEGORIES":
		for _, t := range splitVCardList(rawValue, ',') {
			c.Tags = appendUnique(c.Tags, t)
		}
	}
}

// structuredName turns N (Family;Given;Middle;Prefix;Suffix) into "Prefix Given Middle Family Suffix".
func structuredName(raw string) string {
	parts := splitVCardList(raw, ';')
	at := func(i int) string {
		if i < len(parts) {
			return parts[i]
		}
		return ""
	}
	var words []string
	for _, w := range []string{at(3), at(1), at(2), at(0), at(4)} {
		if w != "" {
			words = append(words, w)
		}
	}
	return strings.Join(words, " ")
}

// splitVCardList splits a vCard value on sep, honouring escaped separators.
func splitVCardList(raw string, sep byte) []string {
	var out []string
	var cur strings.Builder
	for i := 0; i < len(raw); i++ {
		if raw[i] == '\\' && i+1 < len(raw) {
			cur.WriteByte(raw[i])
			cur.WriteByte(raw[i+1])
			i++
			continue
		}
		if raw[i] == sep {
			out = append(out, strings.TrimSpace(unescapeVCard(cur.String())))
			cur.Reset()
			continue
		}
		cur.WriteByte(raw[i])
	}
	out = append(out, strings.TrimSpace(unescapeVCard(cur.String())))
	return out
}

// unescapeVCard reverses the vCard text escaping in a single pass.
func unescapeVCard(s string) string {
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		if s[i] == '\\' && i+1 < len(s) {
			switch s[i+1] {
			case 'n', 'N':
				b.WriteByte('\n')
			default:
				b.WriteByte(s[i+1])
			}
			i++
			continue
		}
		b.WriteByte(s[i])
	}
	return b.String()
}

// decodeQP decodes a quoted-printable value (vCard 2.1). Invalid escapes are kept as written.
func decodeQP(s string) string {
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		if s[i] == '=' && i+2 < len(s) && isHex(s[i+1]) && isHex(s[i+2]) {
			b.WriteByte(unhex(s[i+1])<<4 | unhex(s[i+2]))
			i += 2
			continue
		}
		b.WriteByte(s[i])
	}
	return b.String()
}

func isHex(c byte) bool {
	return (c >= '0' && c <= '9') || (c >= 'A' && c <= 'F') || (c >= 'a' && c <= 'f')
}

func unhex(c byte) byte {
	switch {
	case c >= '0' && c <= '9':
		return c - '0'
	case c >= 'a' && c <= 'f':
		return c - 'a' + 10
	default:
		return c - 'A' + 10
	}
}
