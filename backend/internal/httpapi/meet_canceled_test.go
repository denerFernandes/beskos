package httpapi

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/google/uuid"

	"github.com/beskosorg/beskos/backend/internal/db"
)

// A canceled meeting is not a room for members either, the organizer included: the join answers
// with the canceled state and no media token, and its breakouts refuse a token too.
func TestJoinRefusesCanceledMeeting(t *testing.T) {
	organizer := person("owner", false)
	member := person("member", false)
	m := db.Meeting{ID: uuid.New(), TenantID: testTenant, OwnerUserID: organizer.ID, Title: "Weekly",
		RoomName: "beskos-1a2b3c4d", Status: "canceled"}
	for name, actor := range map[string]db.MailUser{"organizer": organizer, "member": member} {
		srv := newRankServer(t, actor, map[string]any{"GetMeetingByRoom": m, "GetMeetingInTenant": m})
		srv.meet = &meet{}

		w := call(srv.handleJoinMeet, actor, `{"room":"beskos-1a2b3c4d"}`, nil)
		var got map[string]any
		_ = json.Unmarshal(w.Body.Bytes(), &got)
		if w.Code != http.StatusOK || got["canceled"] != true || got["token"] != nil {
			t.Errorf("%s join: got %d %s, want 200 with canceled and no token", name, w.Code, w.Body)
		}

		w = call(srv.handleBreakoutToken, actor, ``, map[string]string{"id": m.ID.String(), "bid": uuid.NewString()})
		if w.Code != http.StatusConflict || errCode(w) != "meet.canceled" {
			t.Errorf("%s breakout: got %d %q, want 409 meet.canceled", name, w.Code, errCode(w))
		}
	}
}
