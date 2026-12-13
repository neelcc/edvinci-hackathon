import { useState } from "react";
import { Link } from "react-router-dom";
import { ChevronDown, FileText, Search } from "lucide-react";
import { Button } from "./ui/button";
import type { DocumentRow } from "@/features/documents/data";
export function DocumentSelector({
  docs,
  selected,
  onSelect,
}: {
  docs: DocumentRow[];
  onSelect: (doc: DocumentRow) => void;
  selected?: DocumentRow;
}) {
  const [open, setOpen] = useState(false),
    [search, setSearch] = useState("");
  const matches = docs.filter(
    (d) =>
      d.status === "READY" &&
      d.name.toLowerCase().includes(search.toLowerCase()),
  );
  return (
    <div
      className="selector"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") setOpen(false);
      }}
    >
      <Button
        variant="outline"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <FileText size={15} />
        {selected?.name ?? "Select a document"}
        <ChevronDown size={14} />
      </Button>
      {open && (
        <div className="doc-menu">
          <label className="search">
            <Search size={14} />
            <input
              autoFocus
              aria-label="Search ready documents"
              placeholder="Search ready documents…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          {matches.map((d) => (
            <button
              key={d.id}
              onClick={() => {
                setOpen(false);
                onSelect(d);
              }}
            >
              <FileText size={15} />
              {d.name}
            </button>
          ))}
          {!matches.length && (
            <p>
              No ready documents found.{" "}
              <Link to="/learn/documents">Open library</Link>
            </p>
          )}
        </div>
      )}
    </div>
  );
}
