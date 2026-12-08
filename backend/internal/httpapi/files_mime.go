package httpapi

import (
	"mime"
	"strings"
)

// previewTypes covers the formats the viewer previews inline. The system MIME table varies by
// image (a minimal container has almost none), so these never depend on it.
var previewTypes = map[string]string{
	"png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "gif": "image/gif",
	"webp": "image/webp", "bmp": "image/bmp", "avif": "image/avif", "heic": "image/heic",
	"pdf": "application/pdf",
	"mp3": "audio/mpeg", "wav": "audio/wav", "flac": "audio/flac", "ogg": "audio/ogg",
	"m4a": "audio/mp4", "aac": "audio/aac",
	"mp4": "video/mp4", "m4v": "video/mp4", "mov": "video/quicktime", "webm": "video/webm",
	"mkv": "video/x-matroska", "avi": "video/x-msvideo",
	"txt": "text/plain; charset=utf-8", "log": "text/plain; charset=utf-8",
}

// contentTypeFor returns the Content-Type of a file name: the built-in preview table first, then
// the system table. Empty when the extension is unknown.
func contentTypeFor(name string) string {
	ext := strings.ToLower(extOf(name))
	if ct, ok := previewTypes[ext]; ok {
		return ct
	}
	if ext == "" {
		return ""
	}
	return mime.TypeByExtension("." + ext)
}
