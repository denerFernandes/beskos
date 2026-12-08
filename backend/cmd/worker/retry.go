package main

import (
	"encoding/json"
	"errors"
	"log"
	"strings"
	"time"
)

// Retry policy shared by the two loops that act on a person's mailbox later (outbox and snooze).
// A failure is either transient (the network, Stalwart restarting, a credential the person can
// renew by signing in again) and worth retrying with backoff, or permanent (Stalwart refused the
// submission, the plan forbids it) and reported now. A transient failure that keeps happening
// becomes permanent after maxAttempts, so no row is retried forever.

const (
	maxAttempts    = 6
	baseRetryDelay = 30 * time.Second
	maxRetryDelay  = 30 * time.Minute
)

// Stable reasons stored in outbox_emails.fail_reason. They are error codes: the person sees them
// translated as server.<code>, in the notification and in the scheduled list.
const (
	reasonAccountBlocked = "account.sending_blocked"
	reasonDailyLimit     = "mail.daily_limit_reached"
	reasonCredential     = "outbox.credential_unavailable"
	reasonFromRejected   = "outbox.from_rejected"
	reasonRcptsRejected  = "outbox.recipients_rejected"
	reasonDraftMissing   = "outbox.draft_missing"
	reasonRejected       = "outbox.rejected"
	reasonUnavailable    = "outbox.unavailable"
)

// Reasons stored in snoozed_emails.fail_reason (operator-facing; the person gets one fixed notice).
const (
	snoozeCredential  = "snooze.credential_unavailable"
	snoozeUnavailable = "snooze.unavailable"
)

// failure is one failed try: why, and whether trying again could help.
type failure struct {
	reason    string
	transient bool
}

// retryDelay is the wait before the next try of a row that has now failed `attempts` times:
// 30s, 1m, 2m, 4m... capped at maxRetryDelay.
func retryDelay(attempts int) time.Duration {
	d := baseRetryDelay
	for i := 1; i < attempts && d < maxRetryDelay; i++ {
		d *= 2
	}
	if d > maxRetryDelay {
		d = maxRetryDelay
	}
	return d
}

// giveUp reports whether a row that had already failed `previous` times fails for good with f.
func giveUp(previous int, f failure) bool {
	return !f.transient || previous+1 >= maxAttempts
}

// errSubmissionRejected and errJMAPStatus mark the two shapes of mailbox.UserClient errors the
// classifier tells apart; the client returns plain fmt errors, so the match is on their text.
var (
	errNoCredential       = errors.New("no stored mailbox credential")
	errSubmissionRejected = errors.New("submission rejected: ")
	errJMAPStatus         = errors.New("jmap user: status ")
)

// classifySubmitError sorts an EmailSubmission failure. A refusal by Stalwart (notCreated) is
// permanent and carries a SetError type that says which part of the message was refused; an
// authentication failure means the stored credential no longer works; anything else is the
// path to the server and is retried.
func classifySubmitError(err error) failure {
	msg := err.Error()
	if i := strings.Index(msg, errSubmissionRejected.Error()); i >= 0 {
		return failure{reason: rejectionReason(msg[i+len(errSubmissionRejected.Error()):])}
	}
	if isAuthFailure(msg) {
		return failure{reason: reasonCredential, transient: true}
	}
	return failure{reason: reasonUnavailable, transient: true}
}

// classifyWakeError sorts a snooze wake-up failure. All of them are retried: the move is harmless
// to repeat and nothing about the message itself can make it fail.
func classifyWakeError(err error) failure {
	if isAuthFailure(err.Error()) {
		return failure{reason: snoozeCredential, transient: true}
	}
	return failure{reason: snoozeUnavailable, transient: true}
}

func isAuthFailure(msg string) bool {
	return strings.Contains(msg, errJMAPStatus.Error()+"401") || strings.Contains(msg, errJMAPStatus.Error()+"403")
}

// rejectionReason maps the EmailSubmission/set response (with its notCreated SetErrors) to a reason.
func rejectionReason(body string) string {
	var res struct {
		NotCreated map[string]struct {
			Type       string   `json:"type"`
			Properties []string `json:"properties"`
		} `json:"notCreated"`
	}
	if err := json.Unmarshal([]byte(body), &res); err != nil {
		return reasonRejected
	}
	for _, se := range res.NotCreated {
		switch se.Type {
		case "forbiddenFrom", "forbiddenMailFrom":
			return reasonFromRejected
		case "invalidRecipients", "noRecipients", "tooManyRecipients":
			return reasonRcptsRejected
		case "notFound":
			return reasonDraftMissing
		case "invalidProperties":
			for _, p := range se.Properties {
				if p == "emailId" {
					return reasonDraftMissing
				}
			}
		}
	}
	return reasonRejected
}

// streakAlarm is how many failures in a row, across rows, make a loop shout (law 2.8).
const streakAlarm = 5

// failStreak counts consecutive failed tries across rows of one loop. One row failing is that
// row's problem and goes to its owner; every row failing is an outage (the encryption key changed,
// Stalwart is unreachable) that only the log can report, so past streakAlarm it shouts, keeps
// shouting every 20 more, and announces the recovery. Policy refusals (blocked account, daily
// limit) are decisions, not failures, and do not count.
type failStreak struct {
	name        string
	consecutive int
	logf        func(format string, args ...any)
}

func newFailStreak(name string) *failStreak {
	return &failStreak{name: name, logf: log.Printf}
}

func (s *failStreak) failed(reason string, err error) {
	s.consecutive++
	switch {
	case s.consecutive == streakAlarm:
		s.logf("%s: FAILING -- %d tries in a row failed, across rows; last: %s: %v", s.name, s.consecutive, reason, err)
	case s.consecutive > streakAlarm && s.consecutive%20 == 0:
		s.logf("%s: still failing after %d tries in a row; last: %s: %v", s.name, s.consecutive, reason, err)
	}
}

func (s *failStreak) succeeded() {
	if s.consecutive >= streakAlarm {
		s.logf("%s: RECOVERED after %d failed tries in a row", s.name, s.consecutive)
	}
	s.consecutive = 0
}
