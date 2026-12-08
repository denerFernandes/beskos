import { req } from "./backend";
import type { HistoryPage } from "./chatHistory";

// Message-list requests with the paging fields the list relies on (see chatHistory.ts). Kept apart
// from chatApi.ts so the optional window fields stay typed in one place.
const path = (channelId: string, query = "") => `/api/chat/channels/${encodeURIComponent(channelId)}/messages${query}`;

export const historyApi = {
  latest: (channelId: string) => req<HistoryPage>(path(channelId)),
  before: (channelId: string, createdAt: string) => req<HistoryPage>(path(channelId, `?before=${encodeURIComponent(createdAt)}`)),
  after: (channelId: string, messageId: string) => req<HistoryPage>(path(channelId, `?after=${encodeURIComponent(messageId)}`)),
  around: (channelId: string, messageId: string) => req<HistoryPage>(path(channelId, `?around=${encodeURIComponent(messageId)}`)),
};
