package notify

import "html"

// MeetingInvite: a scheduled Meet meeting. It carries the guest link (/j/<room>), which opens the
// call without an account; an invitee from outside the organization has no other way in. updated
// marks a change (title or time) to a meeting the recipient was already invited to.
func MeetingInvite(lang, actor, title, when, meetURL string, updated bool) Msg {
	who := html.EscapeString(actor)
	subjectPT := "Convite: " + title                      // lang:ok
	introPT := who + " convidou-o para uma videochamada." // lang:ok
	subjectEN, introEN := "Invitation: "+title, who+" invited you to a video call."
	if updated {
		subjectPT = "Reunião atualizada: " + title                             // lang:ok
		introPT = who + " alterou uma videochamada para a qual foi convidado." // lang:ok
		subjectEN, introEN = "Meeting updated: "+title, who+" changed a video call you were invited to."
	}
	var lines []Line
	if when != "" {
		lines = append(lines, Line{tr(lang, "Quando", "When"), when}) // lang:ok
	}
	cta := ""
	if meetURL != "" {
		ctaPT := "Entrar na videochamada" // lang:ok
		cta = tr(lang, ctaPT, "Join the video call")
		lines = append(lines, Line{tr(lang, "Videochamada", "Video call"), meetURL}) // lang:ok
	}
	footerPT := "Recebeu este convite porque foi indicado como participante." // lang:ok
	footer := tr(lang, footerPT, "You're getting this invitation because you were listed as an attendee.")
	return build(lang, tr(lang, subjectPT, subjectEN), tr(lang, introPT, introEN), lines, cta, meetURL, footer)
}
