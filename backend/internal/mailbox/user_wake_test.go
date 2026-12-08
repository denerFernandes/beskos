package mailbox

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// jmapFake answers /jmap/session and replays canned responses per method, recording each request body.
func jmapFake(t *testing.T, replies map[string]string) (*UserClient, *[]string) {
	t.Helper()
	var bodies []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/jmap/session" {
			_, _ = w.Write([]byte(`{"primaryAccounts":{"urn:ietf:params:jmap:mail":"acc1"}}`))
			return
		}
		b, _ := io.ReadAll(r.Body)
		bodies = append(bodies, string(b))
		var req struct {
			MethodCalls [][]json.RawMessage `json:"methodCalls"`
		}
		_ = json.Unmarshal(b, &req)
		var out []string
		for _, c := range req.MethodCalls {
			var name string
			_ = json.Unmarshal(c[0], &name)
			out = append(out, `["`+name+`",`+replies[name]+`,"x"]`)
		}
		_, _ = w.Write([]byte(`{"methodResponses":[` + strings.Join(out, ",") + `]}`))
	}))
	t.Cleanup(srv.Close)
	return NewUserClient(srv.URL, "cred"), &bodies
}

const boxes = `{"list":[{"id":"in","name":"Inbox","role":"inbox"},{"id":"sn","name":"Snoozed","role":null},{"id":"tr","name":"Trash","role":"trash"}]}`

func wakeCalls(bodies []string) int {
	n := 0
	for _, b := range bodies {
		if strings.Contains(b, "Email/set") {
			n++
		}
	}
	return n
}

func TestMoveToInboxWakesMessageStillSnoozed(t *testing.T) {
	u, bodies := jmapFake(t, map[string]string{
		"Mailbox/get": boxes, "Email/get": `{"list":[{"id":"e1","mailboxIds":{"sn":true}}]}`, "Email/set": `{}`,
	})
	if err := u.MoveToInbox(context.Background(), "e1"); err != nil {
		t.Fatal(err)
	}
	if wakeCalls(*bodies) != 1 {
		t.Fatalf("want one Email/set, got %v", *bodies)
	}
	last := (*bodies)[len(*bodies)-1]
	if !strings.Contains(last, `"mailboxIds/sn":null`) || !strings.Contains(last, `"mailboxIds/in":true`) {
		t.Errorf("unexpected patch: %s", last)
	}
}

func TestMoveToInboxLeavesMessageMovedElsewhere(t *testing.T) {
	for name, email := range map[string]string{
		"trash":   `{"list":[{"id":"e1","mailboxIds":{"tr":true}}]}`,
		"deleted": `{"list":[],"notFound":["e1"]}`,
	} {
		u, bodies := jmapFake(t, map[string]string{"Mailbox/get": boxes, "Email/get": email, "Email/set": `{}`})
		if err := u.MoveToInbox(context.Background(), "e1"); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if wakeCalls(*bodies) != 0 {
			t.Errorf("%s: the message must be left alone, got %v", name, *bodies)
		}
	}
}

func TestMoveToInboxReportsRefusedUpdate(t *testing.T) {
	u, _ := jmapFake(t, map[string]string{
		"Mailbox/get": boxes, "Email/get": `{"list":[{"id":"e1","mailboxIds":{"sn":true}}]}`,
		"Email/set": `{"notUpdated":{"e1":{"type":"forbidden"}}}`,
	})
	if err := u.MoveToInbox(context.Background(), "e1"); err == nil {
		t.Fatal("a refused update must be an error so the worker retries")
	}
}

func TestDestroyIdentityRemovesOnlyMatchingAddress(t *testing.T) {
	u, bodies := jmapFake(t, map[string]string{
		"Identity/get": `{"list":[{"id":"i1","email":"ana@x.com"},{"id":"i2","email":"Sales@x.com"}]}`,
		"Identity/set": `{"destroyed":["i2"]}`,
	})
	if err := u.DestroyIdentity(context.Background(), "sales@x.com"); err != nil {
		t.Fatal(err)
	}
	last := (*bodies)[len(*bodies)-1]
	if !strings.Contains(last, `"destroy":["i2"]`) || strings.Contains(last, "i1") {
		t.Errorf("unexpected destroy: %s", last)
	}
}

func TestDestroyIdentityWithNoMatchIsNotAnError(t *testing.T) {
	u, bodies := jmapFake(t, map[string]string{"Identity/get": `{"list":[{"id":"i1","email":"ana@x.com"}]}`})
	if err := u.DestroyIdentity(context.Background(), "sales@x.com"); err != nil {
		t.Fatal(err)
	}
	for _, b := range *bodies {
		if strings.Contains(b, "Identity/set") {
			t.Error("nothing to destroy, no Identity/set expected")
		}
	}
}

func TestDestroyIdentityReportsRefusal(t *testing.T) {
	u, _ := jmapFake(t, map[string]string{
		"Identity/get": `{"list":[{"id":"i1","email":"a@x.com"}]}`,
		"Identity/set": `{"notDestroyed":{"i1":{"type":"forbidden"}}}`,
	})
	if err := u.DestroyIdentity(context.Background(), "a@x.com"); err == nil {
		t.Fatal("want error")
	}
}
