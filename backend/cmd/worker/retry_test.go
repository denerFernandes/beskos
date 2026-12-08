package main

import (
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"
)

func TestRetryDelayDoublesAndCaps(t *testing.T) {
	want := []time.Duration{30 * time.Second, time.Minute, 2 * time.Minute, 4 * time.Minute, 8 * time.Minute, 16 * time.Minute, 30 * time.Minute, 30 * time.Minute}
	for i, w := range want {
		if got := retryDelay(i + 1); got != w {
			t.Errorf("retryDelay(%d) = %s, want %s", i+1, got, w)
		}
	}
}

func TestGiveUp(t *testing.T) {
	transient := failure{reason: reasonUnavailable, transient: true}
	permanent := failure{reason: reasonRejected}
	if giveUp(0, transient) {
		t.Error("a first transient failure must be retried")
	}
	if !giveUp(maxAttempts-1, transient) {
		t.Errorf("the %dth transient failure must end the row", maxAttempts)
	}
	if !giveUp(0, permanent) {
		t.Error("a permanent failure must end the row at once")
	}
}

func TestClassifySubmitError(t *testing.T) {
	rejected := func(body string) error { return fmt.Errorf("jmap user: submission rejected: %s", body) }
	cases := []struct {
		name      string
		err       error
		reason    string
		transient bool
	}{
		{"bad from", rejected(`{"notCreated":{"sub":{"type":"forbiddenFrom"}}}`), reasonFromRejected, false},
		{"bad mail from", rejected(`{"notCreated":{"sub":{"type":"forbiddenMailFrom"}}}`), reasonFromRejected, false},
		{"bad recipients", rejected(`{"notCreated":{"sub":{"type":"invalidRecipients"}}}`), reasonRcptsRejected, false},
		{"draft gone", rejected(`{"notCreated":{"sub":{"type":"invalidProperties","properties":["emailId"]}}}`), reasonDraftMissing, false},
		{"draft not found", rejected(`{"notCreated":{"sub":{"type":"notFound"}}}`), reasonDraftMissing, false},
		{"other refusal", rejected(`{"notCreated":{"sub":{"type":"forbiddenToSend"}}}`), reasonRejected, false},
		{"unreadable refusal", rejected(`not json`), reasonRejected, false},
		{"expired credential", errors.New("jmap user: status 401"), reasonCredential, true},
		{"server down", errors.New("dial tcp: connection refused"), reasonUnavailable, true},
		{"server error", errors.New("jmap user: status 503"), reasonUnavailable, true},
	}
	for _, c := range cases {
		got := classifySubmitError(c.err)
		if got.reason != c.reason || got.transient != c.transient {
			t.Errorf("%s: got %+v, want reason=%s transient=%v", c.name, got, c.reason, c.transient)
		}
	}
}

func TestClassifyWakeErrorAlwaysRetries(t *testing.T) {
	if f := classifyWakeError(errors.New("jmap user: status 403")); f.reason != snoozeCredential || !f.transient {
		t.Errorf("auth failure: got %+v", f)
	}
	if f := classifyWakeError(errors.New("timeout")); f.reason != snoozeUnavailable || !f.transient {
		t.Errorf("network failure: got %+v", f)
	}
}

func TestFailStreakEscalatesAndRecovers(t *testing.T) {
	var logs []string
	s := &failStreak{name: "outbox", logf: func(f string, a ...any) { logs = append(logs, fmt.Sprintf(f, a...)) }}
	boom := errors.New("boom")

	for i := 0; i < streakAlarm-1; i++ {
		s.failed(reasonCredential, boom)
	}
	if len(logs) != 0 {
		t.Fatalf("below the threshold nothing is shouted, got %q", logs)
	}
	s.failed(reasonCredential, boom)
	if len(logs) != 1 || !strings.Contains(logs[0], "FAILING") {
		t.Fatalf("at the threshold the streak must shout once, got %q", logs)
	}
	for s.consecutive < 20 {
		s.failed(reasonCredential, boom)
	}
	if len(logs) != 2 || !strings.Contains(logs[1], "still failing") {
		t.Fatalf("a long streak must keep reminding, got %q", logs)
	}
	s.succeeded()
	if len(logs) != 3 || !strings.Contains(logs[2], "RECOVERED") || s.consecutive != 0 {
		t.Fatalf("recovery must be announced and reset the count, got %q", logs)
	}

	// A success before the threshold resets silently.
	s.failed(reasonCredential, boom)
	s.succeeded()
	if len(logs) != 3 {
		t.Fatalf("a short streak ends without noise, got %q", logs)
	}
}
