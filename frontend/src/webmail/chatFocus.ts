// The conversation currently open in the chat view (null outside the chat). Read by the app-wide
// live handler to keep that conversation's counts at zero and to skip alerts for it.
let openChannel: string | null = null;

export function setOpenChatChannel(id: string | null): void { openChannel = id; }
export function openChatChannel(): string | null { return openChannel; }
