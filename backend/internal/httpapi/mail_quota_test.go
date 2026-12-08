package httpapi

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestJMAPSubmissionRcpts(t *testing.T) {
	const env3 = `"envelope":{"mailFrom":{"email":"a@x"},"rcptTo":[{"email":"b@x"},{"email":"c@x"},{"email":"d@x"}]}`
	cases := []struct {
		name    string
		body    string
		want    int
		wantErr error
	}{
		{"no submission", `{"methodCalls":[["Email/get",{},"0"]]}`, 0, nil},
		{"no methodCalls", `{"using":[]}`, 0, nil},
		{"envelope with 3 rcpts", `{"methodCalls":[["EmailSubmission/set",{"create":{"s1":{"emailId":"e1",` + env3 + `}}},"0"]]}`, 3, nil},
		{"multiple calls", `{"methodCalls":[["Email/set",{},"0"],["EmailSubmission/set",{"create":{"s":{"envelope":{"rcptTo":[{"email":"b@x"},{"email":"c@x"}]}}}},"1"]]}`, 2, nil},

		// Batching: every create entry and every EmailSubmission/set call adds up.
		{"many creates in one map", `{"methodCalls":[["EmailSubmission/set",{"create":{"a":{` + env3 + `},"b":{` + env3 + `},"c":{"envelope":{"rcptTo":[{"email":"z@x"}]}}}},"0"]]}`, 7, nil},
		{"several set calls", `{"methodCalls":[["EmailSubmission/set",{"create":{"a":{` + env3 + `}}},"0"],["EmailSubmission/set",{"create":{"b":{` + env3 + `}}},"1"]]}`, 6, nil},
		{"onSuccessUpdateEmail still counts creates", `{"methodCalls":[["EmailSubmission/set",{"onSuccessUpdateEmail":{"#a":{"keywords/$draft":null}},"create":{"a":{` + env3 + `}}},"0"]]}`, 3, nil},
		{"onSuccessDestroyEmail still counts creates", `{"methodCalls":[["EmailSubmission/set",{"onSuccessDestroyEmail":["#a"],"create":{"a":{` + env3 + `}}},"0"]]}`, 3, nil},
		{"update only sends nothing", `{"methodCalls":[["EmailSubmission/set",{"update":{"s1":{"undoStatus":"canceled"}}},"0"]]}`, 0, nil},
		{"case-variant method name is still a submission", `{"methodCalls":[["emailsubmission/SET",{"create":{"a":{` + env3 + `}}},"0"]]}`, 3, nil},

		// Recipients must be explicit: the server would derive them from To/Cc/Bcc otherwise.
		{"no envelope", `{"methodCalls":[["EmailSubmission/set",{"create":{"s1":{"emailId":"e1"}}},"0"]]}`, 0, errEnvelopeRequired},
		{"empty rcptTo", `{"methodCalls":[["EmailSubmission/set",{"create":{"s1":{"envelope":{"rcptTo":[]}}}},"0"]]}`, 0, errEnvelopeRequired},
		{"null envelope", `{"methodCalls":[["EmailSubmission/set",{"create":{"s1":{"envelope":null}}},"0"]]}`, 0, errEnvelopeRequired},
		{"case-variant envelope only", `{"methodCalls":[["EmailSubmission/set",{"create":{"s1":{"Envelope":{"rcptTo":[{"email":"b@x"}]}}}},"0"]]}`, 0, errEnvelopeRequired},
		{"back-referenced create map", `{"methodCalls":[["EmailSubmission/set",{"#create":{"resultOf":"0","name":"Email/get","path":"/list"}},"1"]]}`, 0, errEnvelopeRequired},
		{"back-referenced envelope", `{"methodCalls":[["EmailSubmission/set",{"create":{"s1":{"#envelope":{"resultOf":"0","name":"x","path":"/y"}}}},"1"]]}`, 0, errEnvelopeRequired},
		{"rcptTo not an array", `{"methodCalls":[["EmailSubmission/set",{"create":{"s1":{"envelope":{"rcptTo":{"email":"b@x"}}}}},"0"]]}`, 0, errJMAPMalformed},

		// Decoding that could be fooled: duplicate or case-folded keys, trailing data.
		{"case-folded methodCalls blanks the real one", `{"methodCalls":[["EmailSubmission/set",{"create":{"a":{` + env3 + `}}},"0"]],"methodcalls":[]}`, 0, errJMAPMalformed},
		{"exact duplicate methodCalls", `{"methodCalls":[["EmailSubmission/set",{"create":{"a":{` + env3 + `}}},"0"]],"methodCalls":[]}`, 0, errJMAPMalformed},
		{"long-s fold of methodCalls", `{"methodCalls":[["EmailSubmission/set",{"create":{"a":{` + env3 + `}}},"0"]],"methodCallſ":[]}`, 0, errJMAPMalformed},
		{"case-folded create", `{"methodCalls":[["EmailSubmission/set",{"create":{"a":{` + env3 + `}},"crEate":{}},"0"]]}`, 0, errJMAPMalformed},
		{"duplicate create entry id", `{"methodCalls":[["EmailSubmission/set",{"create":{"a":{` + env3 + `},"a":{"envelope":{"rcptTo":[{"email":"b@x"}]}}}},"0"]]}`, 0, errJMAPMalformed},
		{"duplicate rcptTo", `{"methodCalls":[["EmailSubmission/set",{"create":{"a":{"envelope":{"rcptTo":[{"email":"b@x"}],"rcptTo":[{"email":"b@x"},{"email":"c@x"}]}}}},"0"]]}`, 0, errJMAPMalformed},
		{"trailing data", `{"methodCalls":[]} {"methodCalls":[]}`, 0, errJMAPMalformed},
		{"invalid json", `not json`, 0, errJMAPMalformed},
		{"truncated", `{"methodCalls":[["EmailSubmission/set",{"create":`, 0, errJMAPMalformed},
	}
	for _, c := range cases {
		got, err := jmapSubmissionRcpts([]byte(c.body))
		if !errors.Is(err, c.wantErr) {
			t.Errorf("%s: err = %v, want %v", c.name, err, c.wantErr)
			continue
		}
		if got != c.want {
			t.Errorf("%s: got %d, want %d", c.name, got, c.want)
		}
	}
}

// The middleware must look at every POST to the JMAP API, whatever Content-Type it claims, and
// refuse what it cannot meter. Uploads are binary and pass untouched. None of these cases reach
// the database: they are decided before the quota lookup.
func TestJMAPMailQuotaRejectsUnmeterable(t *testing.T) {
	const submit = `{"methodCalls":[["EmailSubmission/set",{"create":{"s1":{"emailId":"e1"}}},"0"]]}`
	cases := []struct {
		name, path, ctype, body string
		want                    int
	}{
		{"text/plain JMAP request", "/jmap/", "text/plain", `{"methodCalls":[]}`, http.StatusUnsupportedMediaType},
		{"no content type", "/jmap/", "", `{"methodCalls":[]}`, http.StatusUnsupportedMediaType},
		{"json-ish content type", "/jmap/", "application/x-not-json", `{"methodCalls":[]}`, http.StatusUnsupportedMediaType},
		{"malformed JSON", "/jmap/", "application/json", `{`, http.StatusBadRequest},
		{"submission without envelope", "/jmap/", "application/json; charset=utf-8", submit, http.StatusBadRequest},
		{"other /jmap/ path is metered too", "/jmap/whatever", "text/plain", submit, http.StatusUnsupportedMediaType},
		{"no submission passes", "/jmap/", "application/json", `{"methodCalls":[["Email/get",{},"0"]]}`, http.StatusTeapot},
		{"upload is binary and passes", "/jmap/upload/abc123/", "text/plain", submit, http.StatusTeapot},
		{"auth path is not the JMAP API", "/auth/token", "application/x-www-form-urlencoded", "a=b", http.StatusTeapot},
	}
	srv := &Server{}
	h := srv.jmapMailQuota(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusTeapot)
	}))
	for _, c := range cases {
		r := httptest.NewRequest(http.MethodPost, c.path, strings.NewReader(c.body))
		if c.ctype != "" {
			r.Header.Set("Content-Type", c.ctype)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != c.want {
			t.Errorf("%s: status = %d, want %d (%s)", c.name, w.Code, c.want, w.Body.String())
		}
	}
}
