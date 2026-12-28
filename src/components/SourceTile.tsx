import { sourceKind } from "./lib/format";
import { DocIcon, PlayIcon, RedditIcon, XLogoIcon } from "./Icons";

export function SourceTile({
  url,
  source,
}: {
  url: string;
  source?: string | null;
}) {
  const kind = sourceKind(url, source);
  if (kind === "x") {
    return (
      <span className="tile tile--x">
        <XLogoIcon size={17} />
      </span>
    );
  }
  if (kind === "reddit") {
    return (
      <span className="tile tile--reddit">
        <RedditIcon size={24} />
      </span>
    );
  }
  if (kind === "youtube") {
    return (
      <span className="tile tile--youtube">
        <PlayIcon size={24} />
      </span>
    );
  }
  return (
    <span className="tile tile--article">
      <DocIcon size={22} />
    </span>
  );
}
