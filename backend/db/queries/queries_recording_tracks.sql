-- Offline recording pipeline (track egress + ffmpeg assembly in the worker). See migration 00104.

-- name: CreateTracksRecording :one
INSERT INTO recordings (tenant_id, room_name, meeting_id, egress_id, blob_key, started_by, mode, priority)
VALUES (@tenant_id, @room_name, @meeting_id, '', '', @started_by, 'tracks', @priority)
RETURNING *;

-- name: InsertRecordingTrack :one
INSERT INTO recording_tracks (recording_id, egress_id, track_id, participant, kind)
VALUES (@recording_id, @egress_id, @track_id, @participant, @kind)
RETURNING *;

-- name: FinishRecordingTrack :execrows
-- Called by the egress_ended webhook for a track egress; returns 0 rows if the egress isn't a
-- track one (the caller then falls back to the RoomComposite logic).
UPDATE recording_tracks SET status = @status, blob_key = @blob_key, ended_at = now()
WHERE egress_id = @egress_id AND status = 'recording';

-- name: ListRecordingTracks :many
SELECT * FROM recording_tracks WHERE recording_id = @recording_id ORDER BY started_at;

-- name: ListActiveRecordingTracks :many
SELECT * FROM recording_tracks WHERE recording_id = @recording_id AND status = 'recording';

-- name: GetActiveTracksRecordingForRoom :one
-- The active tracks-mode recording for a room (to link an egress to tracks published later).
-- A stopped recording waiting for assembly (assembly_status <> '') takes no new tracks.
SELECT * FROM recordings
WHERE room_name = @room_name AND status = 'recording' AND mode = 'tracks' AND assembly_status = ''
ORDER BY started_at DESC LIMIT 1;

-- name: ListOpenTracksRecordingsForRoom :many
-- Tracks recordings of a room that are still capturing (not yet stopped).
SELECT * FROM recordings
WHERE room_name = @room_name AND status = 'recording' AND mode = 'tracks' AND assembly_status = '';

-- name: GetLiveRecordingForRoom :one
-- A recording of the room that is still capturing. Rows older than a day are left to the sweep.
SELECT * FROM recordings
WHERE tenant_id = @tenant_id AND room_name = @room_name AND status = 'recording' AND assembly_status = ''
  AND started_at > now() - interval '24 hours'
ORDER BY started_at DESC LIMIT 1;

-- name: MarkRecordingAssemblyPending :execrows
-- Stops a tracks recording and queues it for assembly. A recording already queued, assembling or
-- assembled is left as it is.
UPDATE recordings SET assembly_status = 'pending', stopped_at = COALESCE(stopped_at, now())
WHERE id = @id AND mode = 'tracks' AND assembly_status = '';

-- name: QueueOrphanTracksRecordings :execrows
-- Worker sweep: queues tracks recordings nobody stopped, either because their meeting has ended
-- since they started or because they are older than started_before.
UPDATE recordings r SET assembly_status = 'pending', stopped_at = COALESCE(r.stopped_at, now())
WHERE r.mode = 'tracks' AND r.status = 'recording' AND r.assembly_status = ''
  AND (r.started_at < @started_before
       OR EXISTS (SELECT 1 FROM meetings m
                  WHERE m.id = r.meeting_id AND m.status = 'ended' AND m.actual_end >= r.started_at
                    AND m.actual_end < @ended_before));

-- name: FailLostRecordingTracks :execrows
-- Worker sweep: a track still 'recording' long after its recording was stopped lost its
-- egress_ended webhook. Marking it failed lets the assembly run with the tracks that arrived.
UPDATE recording_tracks t SET status = 'failed', ended_at = now()
FROM recordings r
WHERE t.recording_id = r.id AND t.status = 'recording'
  AND r.assembly_status = 'pending' AND COALESCE(r.stopped_at, r.started_at) < @stopped_before;

-- name: ClaimAssemblyJob :one
-- Atomic claim of the next job: priority first (offline_priority), then FIFO. Only picks
-- recordings with no track still in 'recording'. Revives an orphaned processing job (>1h = worker died).
UPDATE recordings SET assembly_status = 'processing', assembly_claimed_at = now()
WHERE id = (
    SELECT r.id FROM recordings r
    WHERE r.mode = 'tracks'
      AND (r.assembly_status = 'pending'
           OR (r.assembly_status = 'processing' AND r.assembly_claimed_at < now() - interval '1 hour'))
      AND NOT EXISTS (SELECT 1 FROM recording_tracks t
                      WHERE t.recording_id = r.id AND t.status = 'recording')
    ORDER BY r.priority DESC, r.started_at
    LIMIT 1
    FOR UPDATE SKIP LOCKED
)
RETURNING *;

-- name: SetRecordingAssembled :exec
UPDATE recordings SET status = 'ready', assembly_status = 'done', blob_key = @blob_key,
    ended_at = now(), duration_seconds = @duration_seconds, size_bytes = @size_bytes
WHERE id = @id;

-- name: SetRecordingAssemblyFailed :exec
UPDATE recordings SET status = 'failed', assembly_status = 'failed', ended_at = now() WHERE id = @id;
