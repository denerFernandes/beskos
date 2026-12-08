import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { MailService } from "../jmap/mail";
import type { UploadedBlob } from "../jmap/types";
import { backend } from "./backend";
import { toast } from "./toast";
import { composeErrorText } from "./composeErrors";
import { newCid } from "./composeHtml";

export const INLINE_LIMIT = 10 * 1024 * 1024; // the whole set of attachments above this goes through Files as links
const DRIVE_LIMIT = 100 * 1024 * 1024 * 1024; // fallback per-file cap on Files (the real one comes from /api/files/limits)

// Large attachment: lives in Files and enters the email as a download link (token).
export interface BigAttachment { fileId: string; name: string; size: number; token: string }

// useComposeAttachments holds the composer's attachments: regular ones (JMAP blobs), inline
// images (blobs with a Content-ID), large files sent as Files links, and large files still
// waiting for the person to confirm the Files route. Every change marks the draft dirty.
export function useComposeAttachments({ service, initial, filesOff, maxUploadBytes, markDirty }: {
  service: MailService;
  initial?: UploadedBlob[];
  filesOff: boolean;
  maxUploadBytes?: number;
  markDirty: () => void;
}) {
  const { t } = useTranslation();
  const [atts, setAtts] = useState<UploadedBlob[]>(initial ?? []);
  const [bigAtts, setBigAtts] = useState<BigAttachment[]>([]);
  const [pendingBig, setPendingBig] = useState<File[]>([]);
  const [uploading, setUploading] = useState(0);
  const driveLimit = maxUploadBytes ?? DRIVE_LIMIT;

  const inlineTotal = () => atts.reduce((s, a) => s + a.size, 0);

  async function upload<R>(work: () => Promise<R>): Promise<R | null> {
    setUploading((n) => n + 1);
    try { return await work(); }
    catch (e) { toast(composeErrorText(t, e)); return null; }
    finally { setUploading((n) => n - 1); }
  }

  // Files that fit in what remains of the 10 MB total are attached; the others wait for the
  // person to confirm sending them through Files.
  async function addFiles(files: FileList | File[] | null) {
    if (!files) return;
    markDirty();
    const gb = driveLimit / (1024 * 1024 * 1024);
    let budget = INLINE_LIMIT - inlineTotal();
    const toInline: File[] = [];
    const toBig: File[] = [];
    for (const f of Array.from(files)) {
      if (f.size > driveLimit) { toast(t("webmail.compose.bigTooLarge", { name: f.name, limit: gb.toFixed(gb < 10 ? 1 : 0) })); continue; }
      if (f.size <= budget) { toInline.push(f); budget -= f.size; } else toBig.push(f);
    }
    if (toBig.length) {
      if (filesOff) toBig.forEach((f) => toast(t("webmail.compose.bigNoDrive", { name: f.name })));
      else setPendingBig((p) => [...p, ...toBig]);
    }
    for (const f of toInline) {
      const b = await upload(() => service.uploadBlob(f));
      if (b) setAtts((a) => [...a, b]);
    }
  }

  // uploadInline stores an image as an inline part and returns its blob (with a new Content-ID).
  // It does not mark the draft dirty: the image only counts once the editor references it.
  async function uploadInline(file: Blob, name: string): Promise<UploadedBlob | null> {
    const f = file instanceof File ? file : new File([file], name, { type: file.type });
    const b = await upload(() => service.uploadBlob(f));
    if (!b) return null;
    const inline = { ...b, cid: newCid() };
    setAtts((a) => [...a, inline]);
    return inline;
  }

  // Confirmed: uploads the large files to Files and creates a download link for each one.
  async function confirmBig() {
    const files = pendingBig;
    setPendingBig([]);
    for (const f of files) {
      const big = await upload(async () => {
        const rec = await backend.uploadFile(f);
        const { token } = await backend.fileLink(rec.id);
        return { fileId: rec.id, name: f.name, size: f.size, token };
      });
      if (big) { setBigAtts((a) => [...a, big]); markDirty(); }
    }
  }

  const removeAtt = (a: UploadedBlob) => { setAtts((x) => x.filter((y) => y !== a)); markDirty(); };
  const removeBig = (b: BigAttachment) => { setBigAtts((x) => x.filter((y) => y !== b)); markDirty(); };
  const cancelBig = () => setPendingBig([]);

  return { atts, bigAtts, pendingBig, uploading, addFiles, uploadInline, confirmBig, removeAtt, removeBig, cancelBig };
}
