package notify

import (
	"fmt"
	"html"
)

// Calendar notices: a guest from outside the organization is told when an event moves or is
// canceled, and the reminder push carries its text in the recipient's language.

// EventRescheduled: the event an outside guest was invited to has a new time.
func EventRescheduled(lang, actor, title, when, location, meetURL string) Msg {
	subject := tr(lang, "Evento alterado: ", "Event updated: ") + title // lang:ok
	intro := tr(lang,
		html.EscapeString(actor)+" alterou o horário de um evento para o qual foi convidado.", // lang:ok
		html.EscapeString(actor)+" changed the time of an event you were invited to.")
	lines := []Line{{tr(lang, "Novo horário", "New time"), when}} // lang:ok
	if location != "" {
		lines = append(lines, Line{tr(lang, "Onde", "Where"), location}) // lang:ok
	}
	cta, url := "", ""
	if meetURL != "" {
		cta, url = tr(lang, "Entrar na videochamada", "Join the video call"), meetURL // lang:ok
		lines = append(lines, Line{tr(lang, "Videochamada", "Video call"), meetURL})  // lang:ok
	}
	footer := tr(lang,
		"Recebeu esta mensagem porque foi indicado como participante.", // lang:ok
		"You are receiving this message because you were listed as an attendee.")
	return build(lang, subject, intro, lines, cta, url, footer)
}

// EventCancelled: the event an outside guest was invited to was canceled.
func EventCancelled(lang, actor, title, when string) Msg {
	subject := tr(lang, "Evento cancelado: ", "Event canceled: ") + title // lang:ok
	intro := tr(lang,
		html.EscapeString(actor)+" cancelou um evento para o qual foi convidado.", // lang:ok
		html.EscapeString(actor)+" canceled an event you were invited to.")
	lines := []Line{{tr(lang, "Evento", "Event"), title}, {tr(lang, "Quando", "When"), when}} // lang:ok
	footer := tr(lang,
		"Recebeu esta mensagem porque foi indicado como participante.", // lang:ok
		"You are receiving this message because you were listed as an attendee.")
	return build(lang, subject, intro, lines, "", "", footer)
}

// EventReminder returns the title and body of an event reminder push: the body says how long
// until the event starts, which needs no time zone.
func EventReminder(lang, title string, minutes int) (string, string) {
	head := tr(lang, "Lembrete: ", "Reminder: ") + title // lang:ok
	switch {
	case minutes <= 1:
		return head, tr(lang, "Começa agora.", "Starts now.") // lang:ok
	case minutes < 120:
		return head, fmt.Sprintf(tr(lang, "Começa dentro de %d minutos.", "Starts in %d minutes."), minutes) // lang:ok
	case minutes < 48*60:
		return head, fmt.Sprintf(tr(lang, "Começa dentro de %d horas.", "Starts in %d hours."), minutes/60) // lang:ok
	}
	return head, fmt.Sprintf(tr(lang, "Começa dentro de %d dias.", "Starts in %d days."), minutes/(24*60)) // lang:ok
}
