import { getHandlers } from "@/lib/api/instance";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function GET(req: Request, ctx: RouteContext): Promise<Response> {
  const { id } = await ctx.params;
  return (await getHandlers()).getBookmark(req, id);
}

export async function PATCH(req: Request, ctx: RouteContext): Promise<Response> {
  const { id } = await ctx.params;
  return (await getHandlers()).patchBookmark(req, id);
}

export async function DELETE(req: Request, ctx: RouteContext): Promise<Response> {
  const { id } = await ctx.params;
  return (await getHandlers()).deleteBookmark(req, id);
}
