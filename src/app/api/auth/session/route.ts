import { getHandlers } from "@/lib/api/instance";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
  return (await getHandlers()).session(req);
}
