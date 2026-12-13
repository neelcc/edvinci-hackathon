import { queryOptions, useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
export const labels = {
  NOT_INDEXED: "Not indexed",
  QUEUED: "Queued",
  PROCESSING: "Processing",
  READY: "Ready",
  FAILED: "Failed",
} as const;
export interface DocumentRow {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: string | null;
  status: keyof typeof labels;
  processingError: string | null;
  revision: string | null;
}
export const eligible = (doc: DocumentRow) =>
  doc.status === "FAILED" || doc.status === "NOT_INDEXED";
export const documents = queryOptions({
  queryKey: ["documents"],
  queryFn: ({ signal }) => api<DocumentRow[]>("/api/documents", signal),
});
export const useDocuments = () =>
  useQuery({ ...documents, refetchInterval: 3000 });
export function fileType(mime: string) {
  if (mime.includes("pdf")) return "PDF";
  if (mime.includes("presentation")) return "Slides";
  if (mime.includes("wordprocessing")) return "Word";
  if (mime.includes("google-apps.document")) return "Google Docs";
  return mime === "text/markdown" ? "Markdown" : "Text";
}
