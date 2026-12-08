package main

import (
	"errors"
	"strings"
	"testing"
)

func TestFailureStreakEscalatesAndRecovers(t *testing.T) {
	var f failureStreak
	boom := errors.New("boom")
	for i := 1; i < recordingSweepFailuresBeforeAlarm; i++ {
		if msg := f.observe(boom); strings.Contains(msg, "FAILING") {
			t.Fatalf("pass %d alarmed before the threshold: %q", i, msg)
		}
	}
	if msg := f.observe(boom); !strings.Contains(msg, "FAILING") {
		t.Fatalf("no alarm at the threshold: %q", msg)
	}
	if msg := f.observe(boom); msg != "" {
		t.Fatalf("repeated the alarm on every pass: %q", msg)
	}
	if msg := f.observe(nil); !strings.Contains(msg, "RECOVERED") {
		t.Fatalf("recovery not announced: %q", msg)
	}
	if msg := f.observe(nil); msg != "" {
		t.Fatalf("healthy pass logged: %q", msg)
	}
}

func TestFailureStreakQuietRecoveryBelowThreshold(t *testing.T) {
	var f failureStreak
	f.observe(errors.New("blip"))
	if msg := f.observe(nil); msg != "" {
		t.Fatalf("a single blip announced recovery: %q", msg)
	}
}
