import { useEffect, useRef } from "react";
import type { MailService } from "../jmap/mail";
import type { UploadedBlob } from "../jmap/types";
import { cidValue, dataUrlToBlob } from "./composeHtml";

// useInlineImages keeps the composer's inline images as real inline parts (cid:) of the message
// while the editor shows them from local object URLs. An image in the editor carries
// data-cid="X"; toSendHtml turns it back into src="cid:X" when the message is built.
export function useInlineImages({ editor, service, uploadInline }: {
  editor: React.RefObject<HTMLDivElement | null>;
  service: MailService;
  uploadInline: (file: Blob, name: string) => Promise<UploadedBlob | null>;
}) {
  const urls = useRef<string[]>([]);
  useEffect(() => () => { urls.current.forEach((u) => URL.revokeObjectURL(u)); }, []);

  // showCids displays images that point at parts already on the server (a reopened draft, a
  // forwarded message): each src="cid:X" with a matching attachment is shown from its blob.
  async function showCids(atts: UploadedBlob[]) {
    const imgs = Array.from(editor.current?.querySelectorAll<HTMLImageElement>('img[src^="cid:" i]') ?? []);
    for (const img of imgs) {
      const cid = cidValue(img.getAttribute("src") ?? "");
      const att = atts.find((a) => a.cid === cid);
      if (!att) continue;
      try {
        const url = await service.attachmentObjectUrl(att.blobId, att.name, att.type);
        urls.current.push(url);
        img.setAttribute("data-cid", cid);
        img.setAttribute("src", url);
      } catch { /* the image stays unresolved in the editor; the message still carries the part */ }
    }
  }

  // embedDataImages uploads images embedded as data: URIs (a signature logo) and links them by
  // Content-ID, since most mail clients do not display data: images.
  async function embedDataImages() {
    const imgs = Array.from(editor.current?.querySelectorAll<HTMLImageElement>('img[src^="data:" i]') ?? []);
    for (const [i, img] of imgs.entries()) {
      const blob = dataUrlToBlob(img.getAttribute("src") ?? "");
      if (!blob || !blob.type.startsWith("image/")) continue;
      const ext = blob.type.split("/")[1]?.replace(/[^a-z0-9]/gi, "") || "img";
      const att = await uploadInline(blob, `image-${i + 1}.${ext}`);
      if (att?.cid) img.setAttribute("data-cid", att.cid);
    }
  }

  // insertImage uploads a picked image and inserts it at the cursor.
  async function insertImage(file: File, restoreSelection: () => void): Promise<boolean> {
    const att = await uploadInline(file, file.name);
    if (!att?.cid) return false;
    const url = URL.createObjectURL(file);
    urls.current.push(url);
    restoreSelection();
    document.execCommand("insertHTML", false, `<img src="${url}" data-cid="${att.cid}" style="max-width:100%">`);
    return true;
  }

  return { showCids, embedDataImages, insertImage };
}
