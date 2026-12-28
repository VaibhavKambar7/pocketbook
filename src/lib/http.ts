import { AppError } from "./errors";

const NO_STORE = "no-store";

export function jsonResponse(
  data: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  const h = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": NO_STORE,
    ...headers,
  });
  return new Response(JSON.stringify(data), { status, headers: h });
}

/** Convert any thrown value into the documented error envelope (never leaks internals). */
export function errorToResponse(err: unknown): Response {
  if (err instanceof AppError) {
    return jsonResponse({ error: { code: err.code, message: err.message } }, err.status, err.headers ?? {});
  }
  const detail = err instanceof Error ? `${err.name}: ${err.message}` : "unknown error";
  console.error(`[pocketbook] unhandled API error: ${detail}`);
  return jsonResponse(
    { error: { code: "internal_error", message: "Something went wrong on the server. Try again." } },
    500,
  );
}

/** Read and parse a JSON request body with a hard byte limit. */
export async function readJsonBody(req: Request, maxBytes: number): Promise<unknown> {
  const ct = req.headers.get("content-type") ?? "";
  const mime = ct.split(";")[0]?.trim().toLowerCase() ?? "";
  if (mime !== "application/json") {
    throw new AppError(415, "unsupported_media_type", "Send the request body as application/json.");
  }
  const contentLength = req.headers.get("content-length");
  if (contentLength && /^\d+$/.test(contentLength.trim()) && Number(contentLength) > maxBytes) {
    throw new AppError(413, "payload_too_large", "Request body is too large.");
  }
  let text: string;
  try {
    text = await req.text();
  } catch {
    throw new AppError(400, "invalid_json", "Request body could not be read.");
  }
  if (Buffer.byteLength(text, "utf8") > maxBytes) {
    throw new AppError(413, "payload_too_large", "Request body is too large.");
  }
  if (!text.trim()) throw new AppError(400, "invalid_json", "Request body is required.");
  try {
    return JSON.parse(text);
  } catch {
    throw new AppError(400, "invalid_json", "Request body must be valid JSON.");
  }
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function methodNotAllowed(allow: string[]): Response {
  return jsonResponse(
    { error: { code: "method_not_allowed", message: "Method not allowed." } },
    405,
    { Allow: allow.join(", ") },
  );
}
