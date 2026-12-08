package wiki

// freshHTML renders a stored document with the current renderer at read time. The body_html column
// holds the render made when the page was saved, so a page saved before the renderer handled a block
// type (file, video, audio) would otherwise keep reading without it. body_json is the source of
// truth and the render is deterministic, so this is idempotent and writes nothing. When the document
// yields no HTML (empty or unparseable), the stored render is kept.
func freshHTML(bodyJSON []byte, stored string) string {
	if _, html := derive(bodyJSON); html != "" {
		return html
	}
	return stored
}
