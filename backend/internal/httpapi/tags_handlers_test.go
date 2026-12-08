package httpapi

import (
	"testing"

	"github.com/google/uuid"
)

// A member cannot delete a category from the shared catalog; the check runs before any query.
func TestDeleteTagRequiresOrgAdmin(t *testing.T) {
	srv := &Server{}
	w := call(srv.handleDeleteTag, person("member", false), "", map[string]string{"id": uuid.NewString()})
	checkCode(t, "member", w, 403, "rbac.forbidden")
}
