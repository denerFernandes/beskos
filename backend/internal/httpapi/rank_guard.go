package httpapi

import (
	"net/http"

	"github.com/beskosorg/beskos/backend/internal/db"
	"github.com/beskosorg/beskos/backend/internal/rbac"
)

// The rank rules for acting on another person (law 5.2). The route's permission says whether the
// actor administers members or mailboxes at all; these say on WHOM. Acting on yourself passes here
// and is left to each handler's own rules (no suspending or deleting your own mailbox, and so on).

// mayActOn writes 403 rbac.forbidden and returns false unless the target is the actor or ranks
// strictly below them. A mailbox row with no panel role (role "user") ranks 0: there is nobody
// behind it to protect.
func mayActOn(w http.ResponseWriter, actor, target db.MailUser) bool {
	if actor.ID == target.ID || rbac.CanManage(rbac.Role(actor.Role), rbac.Role(target.Role)) {
		return true
	}
	writeErr(w, http.StatusForbidden, "rbac.forbidden")
	return false
}

// mayGovern is the rule for changing someone's role or removing them: an owner is touched only by an
// owner (members.owner_only, which also keeps internal_admin out), owners govern each other, and
// anyone else needs a strictly higher rank (rbac.forbidden). The last-owner guard stays in the handler.
func mayGovern(w http.ResponseWriter, actor, target db.MailUser) bool {
	a, t := rbac.Role(actor.Role), rbac.Role(target.Role)
	if t == rbac.RoleOwner && a != rbac.RoleOwner {
		writeErr(w, http.StatusForbidden, "members.owner_only")
		return false
	}
	if actor.ID == target.ID || rbac.CanGovern(a, t) {
		return true
	}
	writeErr(w, http.StatusForbidden, "rbac.forbidden")
	return false
}

// mayAssign writes the refusal and returns false when the actor may not hand out the role: owner is an
// owner's to grant (owner_only, the code each route already used), anything else must rank below the actor.
func mayAssign(w http.ResponseWriter, actor db.MailUser, role rbac.Role, ownerOnlyCode string) bool {
	if rbac.CanAssign(rbac.Role(actor.Role), role) {
		return true
	}
	if role == rbac.RoleOwner {
		writeErr(w, http.StatusForbidden, ownerOnlyCode)
	} else {
		writeErr(w, http.StatusForbidden, "rbac.forbidden")
	}
	return false
}
