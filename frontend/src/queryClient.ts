import { QueryClient } from "@tanstack/react-query";

// The app's single query cache. Sign-out empties it, so nothing fetched for one session stays in
// memory for the next.
export const queryClient = new QueryClient();
