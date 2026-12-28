/** Plain-text helpers shared by extraction, enrichment and search. */

const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

export function normalizePlainText(input: string, maxChars?: number): string {
  let out = input.replace(/\r\n?/g, "\n").replace(CONTROL_CHARS, "");
  out = out.replace(/[ \t\f\v\u00A0]+/g, " ");
  out = out.replace(/ *\n */g, "\n");
  out = out.replace(/\n{3,}/g, "\n\n");
  out = out.trim();
  if (maxChars !== undefined && out.length > maxChars) {
    out = truncateText(out, maxChars);
  }
  return out;
}

export function collapseWhitespace(input: string): string {
  return normalizePlainText(input).replace(/\s+/g, " ").trim();
}

/** Truncate to at most maxChars characters, preferring a word boundary. */
export function truncateText(input: string, maxChars: number): string {
  if (input.length <= maxChars) return input;
  if (maxChars <= 1) return input.slice(0, Math.max(0, maxChars));
  const budget = maxChars - 1;
  let cut = input.slice(0, budget);
  const lastSpace = cut.lastIndexOf(" ");
  if (lastSpace > budget * 0.6) {
    cut = cut.slice(0, lastSpace);
  }
  cut = cut.replace(/[\s,;:\-–—([{]+$/u, "");
  return cut + "…";
}

/** Returns true when the text contains nothing but URLs/whitespace/punctuation. */
export function isOnlyUrls(text: string): boolean {
  const withoutUrls = text.replace(/https?:\/\/\S+/gi, " ").replace(/www\.\S+/gi, " ");
  return !/[\p{L}\p{N}]{2,}/u.test(withoutUrls);
}

/**
 * Deterministic title candidate derived from source text: first sentence, capped.
 * Returns "" when the text has no usable words (e.g. only links).
 */
export function firstSentenceTitle(content: string, maxChars = 84): string {
  const text = collapseWhitespace(content);
  if (!text || isOnlyUrls(text)) return "";
  const withoutLeadingUrls = text.replace(/^(?:(?:https?:\/\/|www\.)\S+\s*)+/i, "");
  if (!withoutLeadingUrls) return "";
  const match = withoutLeadingUrls.match(/^(.{1,400}?[.!?。！？])(?:\s|$)/u);
  const sentence = match ? match[1] : withoutLeadingUrls;
  return truncateText(sentence.trim(), maxChars);
}

/** Extractive summary: first ~2 sentences / maxChars characters of the source text. */
export function extractiveSummary(content: string, maxChars = 220): string {
  const text = collapseWhitespace(content);
  if (!text) return "";
  const sentences = text.split(/(?<=[.!?。！？])\s+/u);
  let out = "";
  for (const sentence of sentences) {
    if (!sentence) continue;
    const candidate = out ? `${out} ${sentence}` : sentence;
    if (candidate.length > maxChars) break;
    out = candidate;
    if (out.split(/\s+/).length >= 34) break;
  }
  if (!out) out = truncateText(text, maxChars);
  return out;
}

/** Plain-text excerpt of at most maxChars characters. */
export function excerptOf(content: string, maxChars = 220): string {
  const text = collapseWhitespace(content);
  if (text.length <= maxChars) return text;
  return truncateText(text, maxChars);
}

/** Lowercased word tokens (letters/numbers) for search query parsing. */
export function tokenizeQuery(q: string, maxTokens = 12): string[] {
  const tokens: string[] = [];
  const seen = new Set<string>();
  const matches = q.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  for (const m of matches) {
    if (m.length > 64) continue;
    if (seen.has(m)) continue;
    seen.add(m);
    tokens.push(m);
    if (tokens.length >= maxTokens) break;
  }
  return tokens;
}

/** Lowercased word tokens of a document, used for grounding checks. */
export function tokenizeWords(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

export const STOPWORDS: ReadonlySet<string> = new Set([
  "a", "an", "and", "are", "as", "at", "be", "been", "being", "but", "by", "can", "could", "did",
  "do", "does", "doing", "for", "from", "had", "has", "have", "having", "he", "her", "here", "hers",
  "him", "his", "how", "i", "if", "in", "into", "is", "it", "its", "just", "me", "more", "most",
  "my", "no", "nor", "not", "now", "of", "off", "on", "once", "only", "or", "other", "our", "out",
  "over", "own", "same", "she", "should", "so", "some", "such", "than", "that", "the", "their",
  "theirs", "them", "then", "there", "these", "they", "this", "those", "through", "to", "too",
  "under", "until", "up", "very", "was", "we", "were", "what", "when", "where", "which", "while",
  "who", "whom", "why", "will", "with", "would", "you", "your", "yours", "about", "above", "after",
  "again", "against", "all", "also", "am", "any", "because", "before", "below", "between", "both",
  "during", "each", "few", "further", "own", "s", "t", "d", "ll", "m", "o", "re", "ve", "y",
]);

/** Escape a string for use inside a SQL LIKE pattern with ESCAPE '\'. */
export function escapeLike(input: string): string {
  return input.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function lowerIndex(haystack: string, needle: string, from: number): number {
  return haystack.indexOf(needle, from);
}

/**
 * Build a plain-text snippet around the first match of any search term.
 * Candidates are tried in order; the first one that contains a term wins.
 * Never returns HTML.
 */
export function makeRelevanceSnippet(candidates: string[], terms: string[], maxChars = 220): string {
  const usable = terms.filter((t) => t.length >= 2);
  if (usable.length === 0) return "";
  for (const raw of candidates) {
    const text = collapseWhitespace(raw);
    if (!text) continue;
    const lower = text.toLowerCase();
    let best = -1;
    let bestLen = 0;
    for (const term of usable) {
      const idx = lowerIndex(lower, term, 0);
      if (idx >= 0 && (best === -1 || idx < best)) {
        best = idx;
        bestLen = term.length;
      }
    }
    if (best === -1) continue;
    if (text.length <= maxChars) return text;
    const contextBefore = Math.floor((maxChars - bestLen) * 0.35);
    let start = Math.max(0, best - contextBefore);
    let end = Math.min(text.length, start + maxChars);
    if (end === text.length) start = Math.max(0, end - maxChars);
    if (start > 0) {
      const space = text.indexOf(" ", start);
      if (space !== -1 && space < best) start = space + 1;
    }
    if (end < text.length) {
      const space = text.lastIndexOf(" ", end);
      if (space > best + bestLen) end = space;
    }
    let snippet = text.slice(start, end).trim();
    if (start > 0) snippet = `…${snippet}`;
    if (end < text.length) snippet = `${snippet}…`;
    return snippet;
  }
  return "";
}

/** Normalize text for case-insensitive whole-token grounding checks. */
export function normalizeForGrounding(text: string): string {
  return ` ${tokenizeWords(text).join(" ")} `;
}
