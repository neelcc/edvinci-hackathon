import { useEffect, useRef } from "react";
import { FileText, X, Quote } from "lucide-react";
import { usePanel } from "@/components/Resize";
import type { Citation } from "./data";
export interface SourceSelection {
  citations: Citation[];
  index: number;
}
export function Sources({
  name,
  selection,
  select,
  close,
}: {
  name: string;
  selection: SourceSelection;
  select: (s: SourceSelection) => void;
  close: () => void;
}) {
  const { width, handle } = usePanel(352, 255, 580, "Source panel width", true);
  const source = selection.citations[selection.index],
    heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: "nearest" });
  }, [source]);
  return (
    <aside
      className="sources"
      aria-label="Source viewer"
      style={{ width }}
      onKeyDown={(e) => {
        if (e.key === "Escape") close();
      }}
    >
      {handle}
      <header>
        <h2>Source viewer</h2>
        <button
          aria-label="Close source viewer"
          title="Close sources"
          onClick={close}
        >
          <X size={17} />
        </button>
      </header>
      <div className="source-body">
        <div className="source-document">
          <FileText size={18} />
          <strong>{name}</strong>
        </div>
        <div className="source-tabs" aria-label="Citations">
          {selection.citations.map((_, i) => (
            <button
              key={i}
              aria-pressed={selection.index === i}
              onClick={() => select({ ...selection, index: i })}
            >
              [{i + 1}]
            </button>
          ))}
        </div>
        <h3 ref={heading} tabIndex={-1}>
          {source.headings.join(" / ") || "Document excerpt"}
        </h3>
        {!!source.pageNumbers.length && (
          <small>
            {source.pageNumbers.length > 1 ? "Pages " : "Page "}
            {source.pageNumbers.join(", ")}
          </small>
        )}
        <div className="quote">
          <Quote size={16} />
          <blockquote>{source.supportingText}</blockquote>
        </div>
      </div>
    </aside>
  );
}
