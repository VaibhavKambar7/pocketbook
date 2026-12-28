import type { Metadata } from "next";
import { ShareFlow } from "../../components/ShareFlow";

export const metadata: Metadata = {
  title: "Save to Pocketbook",
  description:
    "Confirm a shared link before it is saved to your private Pocketbook library.",
};

type ShareSearchParams = Promise<Record<string, string | string[] | undefined>>;

function pick(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? "";
  return value ?? "";
}

/**
 * Landing page for the PWA share target: /share?url=…&text=…&title=…
 * Reading the query string never mutates anything; the person must confirm.
 */
export default async function SharePage({
  searchParams,
}: {
  searchParams: ShareSearchParams;
}) {
  const params = await searchParams;
  return (
    <ShareFlow
      shared={{
        url: pick(params.url),
        text: pick(params.text),
        title: pick(params.title),
      }}
    />
  );
}
