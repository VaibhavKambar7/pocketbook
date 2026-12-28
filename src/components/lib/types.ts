export type BookmarkStatus =
  | "pending"
  | "processing"
  | "ready"
  | "needs_content"
  | "failed";

export interface Bookmark {
  id: string;
  url: string;
  title: string;
  description: string;
  author: string;
  source: string;
  status: BookmarkStatus;
  error: string | null;
  createdAt: string;
  updatedAt: string;
  excerpt: string;
}

export type TitleSource =
  | "placeholder"
  | "fetched"
  | "deterministic"
  | "ai"
  | "user";

export type SummarySource = "none" | "meta" | "extractive" | "ai";

export type EnrichmentStatus =
  | "pending"
  | "ok"
  | "not_configured"
  | "failed"
  | "skipped";

export interface BookmarkDetail extends Bookmark {
  content: string;
  notes: string;
  siteName: string;
  titleSource: TitleSource;
  summarySource: SummarySource;
  enrichmentStatus: EnrichmentStatus;
  enrichmentMessage: string | null;
}

export type SearchMode = "list" | "keyword" | "hybrid";

export interface BookmarkListResponse {
  items: Bookmark[];
  nextCursor: string | null;
  searchMode: SearchMode;
}

export interface SessionInfo {
  authenticated: boolean;
  csrfToken?: string;
  expiresAt?: string;
}

/** A bookmark as rendered in the library. `optimistic` rows exist only locally while POST /api/bookmarks is in flight. */
export type UiBookmark = Bookmark & { optimistic?: boolean };

export type LoadPhase = "loading" | "ready" | "error";

export interface SharedInput {
  url?: string;
  text?: string;
  title?: string;
}

export function isInFlight(status: BookmarkStatus): boolean {
  return status === "pending" || status === "processing";
}

/* ------------------------------------------------------------------ */
/* Saved-library chat (POST /api/chat, see CHAT_API_CONTRACT.md)       */
/* ------------------------------------------------------------------ */

export type ChatMode = "ai" | "retrieval_only";

export type ChatProviderStatus =
  | "ok"
  | "not_configured"
  | "unavailable"
  | "rejected"
  | "skipped";

export interface ChatResult {
  id: string;
  url: string;
  title: string;
  source: string;
  author: string;
  excerpt: string;
  whyMatched: string;
  matchedTerms: string[];
}

export interface ChatCitation {
  id: string;
  url: string;
  title: string;
  source: string;
}

export interface ChatProviderInfo {
  status: ChatProviderStatus;
  model: string | null;
  message: string | null;
}

export interface ChatQueryInfo {
  usedTerms: string[];
  semantic: boolean;
  recentFallback: boolean;
}

export interface ChatReply {
  message: string;
  mode: ChatMode;
  results: ChatResult[];
  citations: ChatCitation[];
  unavailableReason: string | null;
  provider: ChatProviderInfo;
  query: ChatQueryInfo | null;
}

export interface ChatTurnMessage {
  role: "user" | "assistant";
  content: string;
}
