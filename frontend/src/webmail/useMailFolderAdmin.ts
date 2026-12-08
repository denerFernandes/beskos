import { useState } from "react";
import type { MailService } from "../jmap/mail";
import { toast } from "./toast";

// Folder create / rename / subfolder / delete from the mail sidebar: the inline-edit state and the
// JMAP calls, with a toast for each outcome.
export function useMailFolderAdmin({ svc, t, activeFolder, onChanged, onActiveDeleted }: {
  svc: MailService;
  t: (key: string) => string;
  activeFolder: string | null;
  onChanged: () => void;
  onActiveDeleted: () => void;
}) {
  const [newFolder, setNewFolder] = useState<string | null>(null);
  const [kebabFolder, setKebabFolder] = useState<string | null>(null);   // folder with the (⋯) menu open
  const [renameFolderId, setRenameFolderId] = useState<string | null>(null);
  const [subfolderOf, setSubfolderOf] = useState<string | null>(null); // create a subfolder inside this one
  const [folderInput, setFolderInput] = useState("");

  async function createFolder() {
    const name = (newFolder ?? "").trim();
    if (!name) { setNewFolder(null); return; }
    try { await svc.createMailbox(name); onChanged(); toast(t("webmail.folderCreated")); }
    catch { toast(t("webmail.actionFailed")); }
    setNewFolder(null);
  }

  async function renameFolder(id: string) {
    const name = folderInput.trim();
    if (name) {
      try { await svc.renameMailbox(id, name); onChanged(); toast(t("webmail.folderRenamed")); }
      catch { toast(t("webmail.actionFailed")); }
    }
    setRenameFolderId(null); setFolderInput("");
  }

  async function createSubfolder(parentId: string) {
    const name = folderInput.trim();
    if (name) {
      try { await svc.createMailbox(name, parentId); onChanged(); toast(t("webmail.folderCreated")); }
      catch { toast(t("webmail.actionFailed")); }
    }
    setSubfolderOf(null); setFolderInput("");
  }

  async function deleteFolder(id: string) {
    setKebabFolder(null);
    try {
      await svc.deleteMailbox(id);
      if (activeFolder === id) onActiveDeleted();
      onChanged();
      toast(t("webmail.folderDeleted"));
    } catch (e) {
      const m = (e as Error).message;
      toast(m === "notEmpty" ? t("webmail.folderNotEmpty") : m === "hasChild" ? t("webmail.folderHasChild") : t("webmail.folderDeleteFailed"));
    }
  }

  return {
    newFolder, setNewFolder, onCreateFolder: createFolder,
    kebabFolder, setKebabFolder,
    renameFolderId, setRenameFolderId, onRenameFolder: renameFolder,
    subfolderOf, setSubfolderOf, onCreateSubfolder: createSubfolder,
    folderInput, setFolderInput, onDeleteFolder: deleteFolder,
  };
}
