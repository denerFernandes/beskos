package main

import (
	"context"
	"fmt"
	"log"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/beskosorg/beskos/backend/internal/db"
)

// Recording sweep: a tracks recording is normally stopped by its host or when LiveKit reports the
// room closed. When neither happens (a lost webhook, an API restart), the row stays 'recording'
// and is never assembled. The sweep queues those rows, and fails the tracks whose egress_ended
// webhook never arrived so the assembly can run with the tracks it has.

const (
	recordingSweepInterval = 5 * time.Minute
	// A tracks recording still capturing after this long is treated as abandoned.
	orphanRecordingMaxAge = 12 * time.Hour
	// Time a room has to close normally before the sweep finalizes its recording instead.
	roomClosedGrace = 10 * time.Minute
	// Time a stopped track egress has to report its end before it is treated as lost.
	lostTrackGrace = 30 * time.Minute
	// Consecutive failed passes before the sweep reports an outage.
	recordingSweepFailuresBeforeAlarm = 3
)

func startRecordingSweep(q *db.Queries) {
	go func() {
		var streak failureStreak
		t := time.NewTicker(recordingSweepInterval)
		defer t.Stop()
		for range t.C {
			ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
			err := sweepRecordings(ctx, q, time.Now())
			cancel()
			if msg := streak.observe(err); msg != "" {
				log.Print(msg)
			}
		}
	}()
	log.Printf("recording sweep started (every %s)", recordingSweepInterval)
}

// sweepRecordings runs one pass at the given time.
func sweepRecordings(ctx context.Context, q *db.Queries, now time.Time) error {
	queued, err := q.QueueOrphanTracksRecordings(ctx, db.QueueOrphanTracksRecordingsParams{
		StartedBefore: now.Add(-orphanRecordingMaxAge),
		EndedBefore:   pgtype.Timestamptz{Time: now.Add(-roomClosedGrace), Valid: true},
	})
	if err != nil {
		return fmt.Errorf("queue orphan recordings: %w", err)
	}
	failed, err := q.FailLostRecordingTracks(ctx, pgtype.Timestamptz{Time: now.Add(-lostTrackGrace), Valid: true})
	if err != nil {
		return fmt.Errorf("fail lost recording tracks: %w", err)
	}
	if queued > 0 || failed > 0 {
		log.Printf("recording sweep: queued %d unstopped recordings for assembly, failed %d lost tracks", queued, failed)
	}
	return nil
}

// failureStreak counts consecutive failed passes of a periodic job and says what to log: every
// failure up to the threshold, an alarm at the threshold, a reminder every tenth failure after
// it, and the recovery once a pass succeeds again.
type failureStreak struct{ consecutive int }

func (f *failureStreak) observe(err error) string {
	if err == nil {
		msg := ""
		if f.consecutive >= recordingSweepFailuresBeforeAlarm {
			msg = fmt.Sprintf("recording sweep: RECOVERED after %d failed passes", f.consecutive)
		}
		f.consecutive = 0
		return msg
	}
	f.consecutive++
	switch {
	case f.consecutive < recordingSweepFailuresBeforeAlarm:
		return fmt.Sprintf("recording sweep: %v", err)
	case f.consecutive == recordingSweepFailuresBeforeAlarm:
		return fmt.Sprintf("recording sweep: FAILING for %d consecutive passes, unstopped recordings "+
			"are not being assembled: %v", f.consecutive, err)
	case f.consecutive%10 == 0:
		return fmt.Sprintf("recording sweep: still failing after %d passes: %v", f.consecutive, err)
	}
	return ""
}
