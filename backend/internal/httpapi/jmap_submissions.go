package httpapi

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
	"unicode"
)

// Recipient counting for JMAP EmailSubmission/set, used by the sending quota (mail_quota.go).
//
// The decoding here is deliberately stricter than encoding/json. Go matches object keys
// case-insensitively and lets the last duplicate win, while the mail server reads keys exactly.
// A body carrying both "methodCalls" and a trailing "methodcalls": [] would then look empty to
// the quota and still send through the server. Every object this file relies on is decoded with
// strictObject, which rejects exact duplicates and keys that differ only by case folding.

var (
	// errJMAPMalformed: the body is not a JMAP request this code can read without ambiguity.
	errJMAPMalformed = errors.New("jmap: malformed or ambiguous request")
	// errEnvelopeRequired: a submission does not state its recipients in an explicit envelope.
	errEnvelopeRequired = errors.New("jmap: submission without an explicit envelope")
)

const submissionSet = "EmailSubmission/set"

// jmapSubmissionRcpts counts the recipients of every EmailSubmission/set create in a JMAP request
// body. 0 means the request submits nothing.
//
// Every submission must carry envelope.rcptTo. Without it the server derives the recipients from
// the Email's To/Cc/Bcc, and counting that would mean resolving the Email: it may be created in
// the same request (a "#id" back-reference) or already stored, and reading it would cost an extra
// round-trip to the server on every send. Both of our clients (the webmail's MailService.send and
// the server-side mailbox.UserClient.SubmitEmail) already send the envelope, so requiring it is
// the smallest rule that is exact. Result references that would hide the creates ("#create") or
// the envelope ("#envelope", "#rcptTo") are refused for the same reason.
func jmapSubmissionRcpts(body []byte) (int, error) {
	root, err := strictObject(body)
	if err != nil {
		return 0, err
	}
	raw, ok := root["methodCalls"]
	if !ok {
		return 0, nil
	}
	var calls []json.RawMessage
	if err := json.Unmarshal(raw, &calls); err != nil {
		return 0, errJMAPMalformed
	}
	total := 0
	for _, call := range calls {
		var parts []json.RawMessage
		if json.Unmarshal(call, &parts) != nil || len(parts) < 2 {
			return 0, errJMAPMalformed
		}
		var name string
		if json.Unmarshal(parts[0], &name) != nil {
			return 0, errJMAPMalformed
		}
		// A case variant is treated as a submission too: refusing to guess how the server
		// matches method names costs nothing for a well-formed client.
		if foldKey(name) != foldKey(submissionSet) {
			continue
		}
		n, err := submissionSetRcpts(parts[1])
		if err != nil {
			return 0, err
		}
		total += n
	}
	return total, nil
}

// submissionSetRcpts counts the recipients of one EmailSubmission/set call's arguments.
// update and destroy send nothing; onSuccessUpdateEmail/onSuccessDestroyEmail act on Emails
// after the creates succeed and send nothing either.
func submissionSetRcpts(rawArgs json.RawMessage) (int, error) {
	args, err := strictObject(rawArgs)
	if err != nil {
		return 0, err
	}
	if hasRefKey(args) {
		return 0, errEnvelopeRequired
	}
	rawCreate, ok := args["create"]
	if !ok || isNull(rawCreate) {
		return 0, nil
	}
	creates, err := strictObject(rawCreate)
	if err != nil {
		return 0, err
	}
	total := 0
	for _, rawEntry := range creates {
		n, err := createRcpts(rawEntry)
		if err != nil {
			return 0, err
		}
		total += n
	}
	return total, nil
}

// createRcpts returns len(envelope.rcptTo) of one EmailSubmission create entry.
func createRcpts(rawEntry json.RawMessage) (int, error) {
	entry, err := strictObject(rawEntry)
	if err != nil {
		return 0, err
	}
	if hasRefKey(entry) {
		return 0, errEnvelopeRequired
	}
	rawEnv, ok := entry["envelope"]
	if !ok || isNull(rawEnv) {
		return 0, errEnvelopeRequired
	}
	env, err := strictObject(rawEnv)
	if err != nil {
		return 0, err
	}
	if hasRefKey(env) {
		return 0, errEnvelopeRequired
	}
	rawRcpt, ok := env["rcptTo"]
	if !ok || isNull(rawRcpt) {
		return 0, errEnvelopeRequired
	}
	var rcpt []json.RawMessage
	if err := json.Unmarshal(rawRcpt, &rcpt); err != nil {
		return 0, errJMAPMalformed
	}
	if len(rcpt) == 0 {
		return 0, errEnvelopeRequired
	}
	return len(rcpt), nil
}

// strictObject decodes one JSON object into its members keyed exactly as written. It fails on
// anything that is not a single object (trailing data included), on a duplicate key, and on two
// keys that are equal under Unicode case folding ("methodCalls" and "methodcalls").
func strictObject(raw []byte) (map[string]json.RawMessage, error) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	if tok, err := dec.Token(); err != nil || tok != json.Delim('{') {
		return nil, errJMAPMalformed
	}
	out := map[string]json.RawMessage{}
	seen := map[string]bool{}
	for dec.More() {
		tok, err := dec.Token()
		if err != nil {
			return nil, errJMAPMalformed
		}
		key, ok := tok.(string)
		if !ok {
			return nil, errJMAPMalformed
		}
		folded := foldKey(key)
		if seen[folded] {
			return nil, fmt.Errorf("%w: ambiguous key %q", errJMAPMalformed, key)
		}
		seen[folded] = true
		var v json.RawMessage
		if err := dec.Decode(&v); err != nil {
			return nil, errJMAPMalformed
		}
		out[key] = v
	}
	if tok, err := dec.Token(); err != nil || tok != json.Delim('}') {
		return nil, errJMAPMalformed
	}
	if _, err := dec.Token(); err != io.EOF {
		return nil, errJMAPMalformed
	}
	return out, nil
}

// foldKey maps every rune to the smallest member of its Unicode case-folding orbit, so two keys
// fold to the same string exactly when strings.EqualFold (and encoding/json) treats them as equal.
func foldKey(s string) string {
	var b strings.Builder
	for _, r := range s {
		low := r
		for f := unicode.SimpleFold(r); f != r; f = unicode.SimpleFold(f) {
			if f < low {
				low = f
			}
		}
		b.WriteRune(low)
	}
	return b.String()
}

// hasRefKey reports whether an object carries a JMAP result reference ("#name") in place of a
// property, which would let the server fill in a value this code cannot see.
func hasRefKey(obj map[string]json.RawMessage) bool {
	for k := range obj {
		if strings.HasPrefix(k, "#") {
			return true
		}
	}
	return false
}

func isNull(raw json.RawMessage) bool {
	return string(bytes.TrimSpace(raw)) == "null"
}
