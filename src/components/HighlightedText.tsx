import { Fragment } from "react";
import { highlightParts } from "./lib/format";

/**
 * Renders plain text with matching search terms wrapped in <mark>.
 * The text is always rendered as React text nodes — never as HTML.
 */
export function HighlightedText({
  text,
  terms,
}: {
  text: string;
  terms: string[];
}) {
  if (!text) return null;
  const parts = highlightParts(text, terms);
  return (
    <>
      {parts.map((part, index) =>
        part.match ? (
          <mark key={index} className="hl">
            {part.text}
          </mark>
        ) : (
          <Fragment key={index}>{part.text}</Fragment>
        ),
      )}
    </>
  );
}
