import { queryOptions } from "@tanstack/react-query";
import { api } from "@/lib/api";
export interface Conversation {
  id: string;
  documentId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}
export interface Citation {
  documentId: string;
  revision: string;
  chunkId: string;
  evidenceId: string;
  supportingText: string;
  headings: string[];
  pageNumbers: number[];
  sourceItems: {
    reference: string;
    label?: string;
    provenance?: {
      page_no: number;
      charspan?: [number, number];
      bbox?: {
        l: number;
        r: number;
        t: number;
        b: number;
        coord_origin?: string;
      };
    }[];
  }[];
}
export interface Message {
  id: string;
  clientMessageId: string;
  role: "USER" | "ASSISTANT";
  content: string;
  status: "ANSWERED" | "PARTIALLY_ANSWERED" | "INSUFFICIENT_EVIDENCE" | null;
  revision: string;
  createdAt: string;
  citationsStale: boolean;
  citations: Citation[];
}
export interface History {
  activeRevision: string | null;
  messages: Message[];
}
export const conversationsPath = (doc: string) =>
  "/api/documents/" + encodeURIComponent(doc) + "/conversations";
export const messagesPath = (doc: string, thread: string) =>
  conversationsPath(doc) + "/" + encodeURIComponent(thread) + "/messages";
export const threads = (doc: string) =>
  queryOptions({
    queryKey: ["threads", doc],
    queryFn: ({ signal }) =>
      api<Conversation[]>(conversationsPath(doc), signal),
  });
export const history = (doc: string, thread: string, revision: string | null) =>
  queryOptions({
    queryKey: ["history", doc, thread, revision],
    queryFn: ({ signal }) => api<History>(messagesPath(doc, thread), signal),
    enabled: !!thread,
  });
