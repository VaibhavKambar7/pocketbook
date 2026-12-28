import type { NormalizedBookmarkUrl } from "../url";
import { retrieveGeneric } from "./generic";
import { retrieveReddit } from "./reddit";
import { SourceError, type ProviderDeps, type RetrievedSource } from "./types";
import { retrieveX } from "./x";

export * from "./types";
export { parseFxTweet, parseOembed, retrieveX } from "./x";
export { parseRedditListing, retrieveReddit } from "./reddit";

/** Dispatch retrieval by provider, falling back to generic HTML extraction. */
export async function retrieveSource(
  parsed: NormalizedBookmarkUrl,
  deps: ProviderDeps,
): Promise<RetrievedSource> {
  if (parsed.provider === "x" && parsed.xStatus) {
    return retrieveX(parsed.xStatus, deps);
  }
  if (parsed.provider === "reddit" && parsed.redditPost) {
    return retrieveReddit(parsed.redditPost, deps);
  }
  return retrieveGeneric(parsed, deps);
}

export { SourceError };
