import { useState, useEffect, useRef } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Search,
  Plus,
  HardDrive,
  Files,
  FileText,
  FileType,
  Presentation,
  ArrowUpRight,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { api, ApiError, origin } from "@/lib/api";
import { useDocuments, documents, labels, eligible, fileType } from "./data";
import { pickFiles, type PickerConfig } from "./picker";
export default function Documents() {
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const q = useDocuments(),
    client = useQueryClient();
  const [search, setSearch] = useState(""),
    [status, setStatus] = useState(""),
    [selection, setSelection] = useState<string[]>([]),
    [notice, setNotice] = useState("");
  const visible = (q.data ?? []).filter(
    (d) =>
      (!status || d.status === status) &&
      d.name.toLowerCase().includes(search.toLowerCase()),
  );
  const candidates = visible.filter(eligible).map((d) => d.id),
    selected = candidates.filter((id) => selection.includes(id));
  const connect = origin + "/api/integrations/drive/connect";
  const action = useMutation({
    mutationFn: async (ids: string[] | "import") => {
      const controller = new AbortController();
      pending.current = controller;
      const { signal } = controller;
      setNotice("");
      if (ids === "import") {
        const config = await api<PickerConfig>("/api/documents/picker", signal);
        const fileIds = await pickFiles(config, signal);
        if (fileIds.length) {
          const r = await api<{ imported: number }>(
            "/api/documents/import",
            signal,
            { fileIds },
          );
          setNotice(r.imported + " imported");
        }
      } else {
        let count = 0;
        for (let i = 0; i < ids.length; i += 50) {
          const r = await api<{ queued: string[] }>(
            "/api/documents/enqueue",
            signal,
            { documentIds: ids.slice(i, i + 50) },
          );
          count += r.queued.length;
        }
        setSelection((current) => current.filter((id) => !ids.includes(id)));
        setNotice(count + " queued for indexing");
      }
    },
    onSettled: () => client.invalidateQueries({ queryKey: documents.queryKey }),
  });
  const all = candidates.length > 0 && selected.length === candidates.length;
  return (
    <section className="library page-scroll">
      <div className="page-title">
        <div>
          <div className="eyebrow">
            <Files size={14} /> Learn library
          </div>
          <h1>My Documents</h1>
          <p>Import and prepare the sources you want to learn from.</p>
        </div>
        <div className="actions">
          <Button asChild variant="outline">
            <a href={connect} target="_blank" rel="noreferrer">
              <HardDrive size={15} />
              Connect Drive
            </a>
          </Button>
          <Button
            disabled={action.isPending}
            onClick={() => action.mutate("import")}
          >
            <Plus size={16} />
            Import documents
          </Button>
        </div>
      </div>
      <div className="toolbar">
        <label className="search">
          <Search size={15} />
          <input
            aria-label="Search documents"
            placeholder="Search documents…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        <select
          aria-label="Filter by status"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
        >
          <option value="">All statuses</option>
          {Object.entries(labels).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
        {selected.length > 0 && (
          <Button
            disabled={action.isPending}
            onClick={() => action.mutate(selected)}
          >
            Make ready ({selected.length})
          </Button>
        )}
      </div>
      {action.error && (
        <p role="alert">
          {action.error.message}{" "}
          {action.error instanceof ApiError && action.error.status === 409 && (
            <a href={connect} target="_blank" rel="noreferrer">
              Connect Google Drive
            </a>
          )}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {q.isError ? (
        <p role="alert">
          {q.error.message}{" "}
          <button onClick={() => void q.refetch()}>Retry</button>
        </p>
      ) : q.isPending ? (
        <p role="status">Loading documents…</p>
      ) : !visible.length ? (
        <div className="empty-library">
          <Files className="feature-icon" />
          <h2>
            {q.data.length ? "No matching documents" : "Your library is empty"}
          </h2>
          <p>
            {q.data.length
              ? "Change your search or status filter."
              : "Import your first document from Google Drive."}
          </p>
        </div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>
                  <input
                    type="checkbox"
                    aria-label="Select all eligible documents"
                    checked={all}
                    disabled={!candidates.length || action.isPending}
                    onChange={() => setSelection(all ? [] : candidates)}
                  />
                </th>
                <th>Document</th>
                <th>Status</th>
                <th>
                  <span className="sr-only">Action</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {visible.map((d) => {
                const type = fileType(d.mimeType),
                  Icon =
                    type === "Slides"
                      ? Presentation
                      : type === "PDF"
                        ? FileType
                        : FileText;
                return (
                  <tr key={d.id}>
                    <td>
                      <input
                        type="checkbox"
                        aria-label={"Select " + d.name}
                        disabled={!eligible(d) || action.isPending}
                        checked={selected.includes(d.id)}
                        onChange={(e) =>
                          setSelection(
                            e.target.checked
                              ? [...selection, d.id]
                              : selection.filter((id) => id !== d.id),
                          )
                        }
                      />
                    </td>
                    <td>
                      <div className="file-row">
                        <span className="file-icon">
                          <Icon size={19} />
                        </span>
                        <div>
                          <strong>{d.name}</strong>
                          <small>
                            {type}
                            {d.sizeBytes !== null
                              ? " · " +
                                Math.ceil(Number(d.sizeBytes) / 1024) +
                                " KB"
                              : ""}
                          </small>
                        </div>
                      </div>
                    </td>
                    <td>
                      <span className={"status " + d.status}>
                        <i />
                        {labels[d.status]}
                      </span>
                      {d.processingError && <small>{d.processingError}</small>}
                    </td>
                    <td>
                      {eligible(d) ? (
                        <Button
                          variant="outline"
                          disabled={action.isPending}
                          onClick={() => action.mutate([d.id])}
                        >
                          {d.status === "FAILED" ? "Retry" : "Make ready"}
                        </Button>
                      ) : d.status === "READY" ? (
                        <Link className="text-link" to={"/learn/chat/" + d.id}>
                          Learn <ArrowUpRight size={13} />
                        </Link>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
