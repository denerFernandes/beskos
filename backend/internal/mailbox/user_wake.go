package mailbox

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
)

// snoozedFolderName is the folder the webmail parks snoozed messages in (no standard JMAP role).
const snoozedFolderName = "Snoozed"

// MoveToInbox wakes a snoozed message: it leaves the Snoozed folder and enters the Inbox. It is a
// no-op, with no error, when the message no longer exists or is no longer in Snoozed (the person
// moved it to Trash or another folder, or took it out themselves) -- waking it then would undo
// that choice. The worker marks the snooze done on a nil return, so it never retries forever.
// Other folders the message belongs to are kept.
func (u *UserClient) MoveToInbox(ctx context.Context, emailID string) error {
	acc, err := u.accountID(ctx)
	if err != nil {
		return err
	}
	resp, err := u.jmap(ctx, []any{
		[]any{"Mailbox/get", map[string]any{"accountId": acc, "ids": nil, "properties": []string{"name", "role"}}, "m"},
		[]any{"Email/get", map[string]any{"accountId": acc, "ids": []string{emailID}, "properties": []string{"mailboxIds"}}, "e"},
	})
	if err != nil {
		return err
	}
	if len(resp) < 2 {
		return fmt.Errorf("jmap user: incomplete wake-up response")
	}
	var boxes struct {
		List []struct {
			ID   string `json:"id"`
			Name string `json:"name"`
			Role string `json:"role"`
		} `json:"list"`
	}
	var emails struct {
		List []struct {
			MailboxIDs map[string]bool `json:"mailboxIds"`
		} `json:"list"`
	}
	if err := json.Unmarshal(resp[0], &boxes); err != nil {
		return fmt.Errorf("decode Mailbox/get: %w", err)
	}
	if err := json.Unmarshal(resp[1], &emails); err != nil {
		return fmt.Errorf("decode Email/get: %w", err)
	}
	if len(emails.List) == 0 {
		return nil // the message is gone
	}
	var inbox, snoozed string
	for _, b := range boxes.List {
		switch {
		case b.Role == "inbox":
			inbox = b.ID
		case b.Role == "" && strings.EqualFold(b.Name, snoozedFolderName):
			snoozed = b.ID
		}
	}
	if inbox == "" {
		return fmt.Errorf("jmap user: no inbox")
	}
	if snoozed == "" || !emails.List[0].MailboxIDs[snoozed] {
		return nil // not where snooze left it: the person moved it on
	}
	set, err := u.jmap(ctx, []any{
		[]any{"Email/set", map[string]any{
			"accountId": acc,
			"update": map[string]any{emailID: map[string]any{
				"mailboxIds/" + snoozed: nil,
				"mailboxIds/" + inbox:   true,
			}},
		}, "s"},
	})
	if err != nil {
		return err
	}
	return notUpdatedErr(set, emailID)
}

// notUpdatedErr turns an Email/set notUpdated entry for id into an error, except notFound (the
// message vanished between the read and the write, which is the same no-op as above).
func notUpdatedErr(resp []json.RawMessage, id string) error {
	if len(resp) == 0 {
		return fmt.Errorf("jmap user: no Email/set response")
	}
	var r struct {
		NotUpdated map[string]struct {
			Type string `json:"type"`
		} `json:"notUpdated"`
	}
	if err := json.Unmarshal(resp[0], &r); err != nil {
		return fmt.Errorf("decode Email/set: %w", err)
	}
	if nu, ok := r.NotUpdated[id]; ok && nu.Type != "notFound" {
		return fmt.Errorf("jmap user: wake-up refused: %s", nu.Type)
	}
	return nil
}

// DestroyIdentity removes the account's sending identity for email, if it has one. Idempotent: no
// such identity is success. Used when an alias is taken away from the person, so the address stops
// being offered (and accepted) as a sender.
func (u *UserClient) DestroyIdentity(ctx context.Context, email string) error {
	acc, err := u.accountID(ctx)
	if err != nil {
		return err
	}
	using := []string{"urn:ietf:params:jmap:core", "urn:ietf:params:jmap:submission"}
	resp, err := u.jmapUsing(ctx, using, []any{
		[]any{"Identity/get", map[string]any{"accountId": acc, "properties": []string{"id", "email"}}, "i"},
	})
	if err != nil {
		return err
	}
	if len(resp) < 1 {
		return fmt.Errorf("jmap user: no identity response")
	}
	var got struct {
		List []struct {
			ID    string `json:"id"`
			Email string `json:"email"`
		} `json:"list"`
	}
	if err := json.Unmarshal(resp[0], &got); err != nil {
		return fmt.Errorf("decode Identity/get: %w", err)
	}
	var ids []string
	for _, i := range got.List {
		if strings.EqualFold(i.Email, email) {
			ids = append(ids, i.ID)
		}
	}
	if len(ids) == 0 {
		return nil
	}
	set, err := u.jmapUsing(ctx, using, []any{
		[]any{"Identity/set", map[string]any{"accountId": acc, "destroy": ids}, "d"},
	})
	if err != nil {
		return err
	}
	var res struct {
		NotDestroyed map[string]struct {
			Type string `json:"type"`
		} `json:"notDestroyed"`
	}
	if len(set) > 0 {
		if err := json.Unmarshal(set[0], &res); err != nil {
			return fmt.Errorf("decode Identity/set: %w", err)
		}
	}
	for _, nd := range res.NotDestroyed {
		if nd.Type != "notFound" {
			return fmt.Errorf("jmap user: identity not destroyed: %s", nd.Type)
		}
	}
	return nil
}
