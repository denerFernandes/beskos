package ses

import (
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

var (
	day0 = time.Date(2026, 12, 8, 0, 0, 0, 0, time.UTC)
	day1 = day0.AddDate(0, 0, 1)
)

// A bucket stamped for yesterday must not be added to today: that is exactly how yesterday's sends
// would end up in today's counter just after midnight.
func TestParseSendResultsKeepsOnlyTheWindow(t *testing.T) {
	body := `{"Results":[
		{"Id":"q0","Timestamps":[` + stamp(day0.Add(-24*time.Hour)) + `,` + stamp(day0) + `],"Values":[500,7]},
		{"Id":"q1","Values":[3]}
	]}`
	sent, failed := parseSendResults([]byte(body), []string{"set-a", "set-b"}, day0, day1)
	if len(failed) != 0 {
		t.Fatalf("unexpected failures: %v", failed)
	}
	if sent["set-a"] != 7 || sent["set-b"] != 3 {
		t.Fatalf("sent = %v, want set-a=7 set-b=3", sent)
	}
}

// An error for one query fails that set only; a set SES did not answer at all also fails, because
// reading silence as zero is the "not yet" that looks like "nothing".
func TestParseSendResultsAttributesErrors(t *testing.T) {
	body := `{"Results":[{"Id":"q0","Values":[4]}],"Errors":[{"Id":"q1","Code":"NotFound","Message":"no"}]}`
	sent, failed := parseSendResults([]byte(body), []string{"a", "b", "c"}, day0, day1)
	if sent["a"] != 4 || failed["a"] != nil {
		t.Fatalf("a: sent %v failed %v", sent["a"], failed["a"])
	}
	if failed["b"] == nil || !strings.Contains(failed["b"].Error(), "NotFound") {
		t.Fatalf("b: want the query error, got %v", failed["b"])
	}
	if failed["c"] == nil {
		t.Fatal("c: no result and no error must count as a failure")
	}
}

func TestParseSendResultsUndecodableFailsEverySet(t *testing.T) {
	_, failed := parseSendResults([]byte("<html>"), []string{"a", "b"}, day0, day1)
	if len(failed) != 2 {
		t.Fatalf("failed = %v, want both sets", failed)
	}
}

// The API takes at most 10 queries per request: 12 sets are two requests, and every set is asked
// for SEND over the given window.
func TestSentByConfigSetBatchesByTen(t *testing.T) {
	var sizes []int
	c := New("eu-west-1", "AKID", "SECRET")
	c.http = &http.Client{Transport: roundTrip(func(r *http.Request) (*http.Response, error) {
		raw, _ := io.ReadAll(r.Body)
		var in struct {
			Queries []struct {
				ID, Metric string
				Dimensions map[string]string
				StartDate  int64
				EndDate    int64
			} `json:"Queries"`
		}
		if err := json.Unmarshal(raw, &in); err != nil {
			t.Fatalf("request body: %v", err)
		}
		sizes = append(sizes, len(in.Queries))
		var results []string
		for _, q := range in.Queries {
			if q.Metric != "SEND" || q.StartDate != day0.Unix() || q.EndDate != day1.Unix() || q.Dimensions["CONFIGURATION_SET"] == "" {
				t.Fatalf("bad query %+v", q)
			}
			results = append(results, `{"Id":"`+q.ID+`","Values":[1]}`)
		}
		return reply(200, `{"Results":[`+strings.Join(results, ",")+`]}`), nil
	})}
	sets := make([]string, 12)
	for i := range sets {
		sets[i] = "set" + string(rune('a'+i))
	}
	sent, failed := c.SentByConfigSet(t.Context(), sets, day0, day1)
	if len(sizes) != 2 || sizes[0] != 10 || sizes[1] != 2 {
		t.Fatalf("request sizes %v, want [10 2]", sizes)
	}
	if len(sent) != 12 || len(failed) != 0 {
		t.Fatalf("sent %d, failed %v", len(sent), failed)
	}
}

// A request that fails fails every set in it, and only those.
func TestSentByConfigSetHTTPErrorFailsTheChunk(t *testing.T) {
	c := New("eu-west-1", "AKID", "SECRET")
	c.http = &http.Client{Transport: roundTrip(func(*http.Request) (*http.Response, error) {
		return reply(400, `{"message":"bad"}`), nil
	})}
	sent, failed := c.SentByConfigSet(t.Context(), []string{"a", "b"}, day0, day1)
	if len(sent) != 0 || len(failed) != 2 || !strings.Contains(failed["a"].Error(), "HTTP 400") {
		t.Fatalf("sent %v failed %v", sent, failed)
	}
}

func TestConfigurationSetExists(t *testing.T) {
	for status, want := range map[int]bool{200: true, 404: false} {
		c := New("eu-west-1", "AKID", "SECRET")
		c.http = &http.Client{Transport: roundTrip(func(r *http.Request) (*http.Response, error) {
			if r.Method != http.MethodGet || r.URL.Path != "/v2/email/configuration-sets/acme-set" {
				t.Fatalf("unexpected %s %s", r.Method, r.URL.Path)
			}
			return reply(status, `{}`), nil
		})}
		got, err := c.ConfigurationSetExists(t.Context(), "acme-set")
		if err != nil || got != want {
			t.Fatalf("status %d: got %v, %v", status, got, err)
		}
	}
	c := New("eu-west-1", "AKID", "SECRET")
	c.http = &http.Client{Transport: roundTrip(func(*http.Request) (*http.Response, error) {
		return reply(429, `{}`), nil
	})}
	if _, err := c.ConfigurationSetExists(t.Context(), "acme-set"); err == nil {
		t.Fatal("a throttled lookup must be an error, not \"missing\"")
	}
}

type roundTrip func(*http.Request) (*http.Response, error)

func (f roundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func reply(status int, body string) *http.Response {
	return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(body)), Header: http.Header{}}
}

func stamp(t time.Time) string {
	b, _ := json.Marshal(t.Unix())
	return string(b)
}
