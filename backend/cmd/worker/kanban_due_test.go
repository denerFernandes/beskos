package main

import "testing"

func TestDueKind(t *testing.T) {
	cases := []struct{ due, today, want string }{
		{"2026-12-07", "2026-12-08", "task_overdue"},
		{"2026-12-08", "2026-12-08", "task_due_soon"},
		{"2026-12-09", "2026-12-08", "task_due_soon"},
	}
	for _, c := range cases {
		if got := dueKind(c.due, c.today); got != c.want {
			t.Errorf("dueKind(%q, %q) = %q, want %q", c.due, c.today, got, c.want)
		}
	}
}
