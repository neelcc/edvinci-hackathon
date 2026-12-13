import { api } from "@/lib/api";
import { queryOptions } from "@tanstack/react-query";
import type { Citation } from "../learn/data";

export interface Summary {
  id: string;
  documentId: string;
  revision: string;
  sectionId: string;
  topic: string;
  startedAt: string;
  endedAt: string | null;
  incomplete: boolean;
  status: "PAUSED" | "ACTIVE" | "ENDED" | "COMPLETED";
}
export interface Turn {
  timestamp?: string;
  role: "student" | "ai";
  text: string;
  partial: boolean;
}
export interface Detail extends Summary {
  turns: Turn[];
  feedback: null | {
    score: number;
    total: number;
    clarity: string;
    revisionTopics: string[];
    findings: {
      concept: string;
      kind: "correct" | "missing" | "misconception";
      studentQuote: string;
      note: string;
      citations: Citation[];
    }[];
  };
}
export type VoiceState =
  | "idle"
  | "connecting"
  | "listening"
  | "thinking"
  | "speaking"
  | "offline"
  | "ending";
export type ServerEvent =
  | { type: "ready"; turns: Turn[] }
  | { type: "turn"; turn: Turn; index: number }
  | { type: "interrupted" | "thinking" | "listening" | "stopped" }
  | { type: "error"; code: string };
export const base = (doc: string) =>
  "/api/documents/" + encodeURIComponent(doc) + "/recall";
export const path = (doc: string, id: string) =>
  base(doc) + "/" + encodeURIComponent(id);
export const list = (doc: string) =>
  queryOptions({
    staleTime: 0,
    queryKey: ["recall", "list", doc],
    queryFn: ({ signal }) => api<Summary[]>(base(doc), signal),
    retry: false,
  });
export const detail = (doc: string, id: string) =>
  queryOptions({
    staleTime: 0,
    queryKey: ["recall", doc, id],
    queryFn: ({ signal }) => api<Detail>(path(doc, id), signal),
    retry: false,
  });
export const view = (s: Summary) =>
  "/recall/" +
  (s.endedAt ? "feedback" : "session") +
  "/" +
  s.documentId +
  "/" +
  s.id;
export const finish = (s: Summary) =>
  api<Detail>(path(s.documentId, s.id) + "/end", undefined, null);
export const limit = 720000;
export function clock(ms: number) {
  const seconds = Math.floor(Math.max(0, ms) / 1000);
  return [Math.floor(seconds / 60), seconds % 60]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
}
export const expired = (s: Summary) =>
  Date.now() - Date.parse(s.startedAt) >= limit;
