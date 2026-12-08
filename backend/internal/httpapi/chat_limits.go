package httpapi

import (
	"encoding/json"
	"errors"
	"fmt"
	"mime"
	"net/http"
	"unicode/utf8"
)

// Size ceilings for chat requests. The byte ceiling bounds what the server reads at all; the rune
// ceiling is the product limit the user sees (error_code chat.too_long).
const (
	chatMaxBodyRunes   = 16000
	chatMaxCanvasRunes = 200000
	// Room for the body after JSON escaping (up to 12 bytes per rune for a \u surrogate pair)
	// plus the mentions and attachment lists.
	chatMaxRequestBytes = 256 << 10
	chatMaxCanvasBytes  = 4 << 20
)

// decodeLimited decodes a JSON body of at most maxBytes. An oversized body answers 413
// chat.too_long; malformed JSON answers 400 request.invalid_json, like decode.
func decodeLimited(w http.ResponseWriter, r *http.Request, v any, maxBytes int64) bool {
	r.Body = http.MaxBytesReader(w, r.Body, maxBytes)
	if err := json.NewDecoder(r.Body).Decode(v); err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			writeErr(w, http.StatusRequestEntityTooLarge, "chat.too_long")
			return false
		}
		writeErr(w, http.StatusBadRequest, "request.invalid_json")
		return false
	}
	return true
}

// tooLongOr413 answers 413 chat.too_long when text has more than maxRunes characters.
func tooLongOr413(w http.ResponseWriter, text string, maxRunes int) bool {
	if utf8.RuneCountInString(text) > maxRunes {
		writeErr(w, http.StatusRequestEntityTooLarge, "chat.too_long")
		return true
	}
	return false
}

// setDownloadHeaders sets the headers of a stored file download. nosniff is always set, and
// inline display is honored only for types that cannot run script on our origin (safeInlineType);
// anything else, HTML and SVG included, is served as an attachment.
func setDownloadHeaders(w http.ResponseWriter, name string, wantInline bool) {
	w.Header().Set("X-Content-Type-Options", "nosniff")
	ct := mime.TypeByExtension("." + extOf(name))
	if wantInline && safeInlineType(ct) {
		w.Header().Set("Content-Type", ct)
		w.Header().Set("Content-Disposition", fmt.Sprintf("inline; filename=%q", name))
		return
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=%q", name))
}
