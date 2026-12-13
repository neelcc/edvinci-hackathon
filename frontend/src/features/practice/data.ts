import {
  queryOptions,
  useMutation,
  useIsMutating,
  useQueryClient,
  useQuery,
} from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { api } from "@/lib/api";
import type { Citation } from "../learn/data";

export interface Section {
  id: string;
  title: string;
  path: string[];
  firstChunk: number;
  lastChunk: number;
  pageNumbers: number[];
}
export interface Outline {
  revision: string;
  sections: Section[];
}
export type PracticeSource =
  | { type: "document" }
  | { type: "section"; selection: string }
  | { type: "conversation"; conversationId: string };
export interface CreatePractice {
  source: PracticeSource;
  count?: number;
}
export type OptionId = "A" | "B" | "C" | "D";
export interface SubmitPractice {
  answers: Record<string, OptionId>;
}
export interface PracticeSummary {
  id: string;
  documentId: string;
  revision: string;
  source: PracticeSource;
  parentId: string | null;
  retestId: string | null;
  status: "OPEN" | "COMPLETED";
  count: number;
  threshold: number;
  score: number | null;
  percentage: number | null;
  mastered: boolean | null;
  retestAvailable: boolean;
  createdAt: string;
  submittedAt: string | null;
}
export interface PracticeQuestion {
  id: string;
  question: string;
  difficulty: "easy" | "medium" | "hard";
  options: { id: OptionId; text: string }[];
}
export interface PracticeTest extends PracticeSummary {
  questions: PracticeQuestion[];
}
export interface GradedQuestion extends PracticeQuestion {
  selected: OptionId;
  correct: OptionId;
  concept: string;
  explanation: string;
  citations: Citation[];
}
export interface PracticeResults extends PracticeSummary {
  status: "COMPLETED";
  score: number;
  percentage: number;
  mastered: boolean;
  submittedAt: string;
  missedConcepts: string[];
  questions: GradedQuestion[];
}

export const labels = {
  document: "Entire document",
  section: "Chapter or topic",
  conversation: "Learn conversation",
};
export const percent = (value: number) => Number(value.toFixed(1)) + "%";
export const testPath = (doc: string, id: string, results = false) =>
  "/practice/" +
  (results ? "results" : "test") +
  "/" +
  encodeURIComponent(doc) +
  "/" +
  encodeURIComponent(id);
const root = (doc: string) =>
  "/api/documents/" + encodeURIComponent(doc) + "/practice";
const path = (doc: string, id: string) =>
  root(doc) + "/assessments/" + encodeURIComponent(id);
export const outline = (doc: string, revision: string | null) =>
  queryOptions({
    queryKey: ["practice", "sections", doc, revision],
    queryFn: ({ signal }) => api<Outline>(root(doc) + "/sections", signal),
    retry: false,
  });
export const history = (doc: string) =>
  queryOptions({
    queryKey: ["practice", "list", doc],
    queryFn: ({ signal }) =>
      api<PracticeSummary[]>(root(doc) + "/assessments", signal),
    retry: false,
  });
export const assessment = (doc: string, id: string) =>
  queryOptions({
    queryKey: ["practice", "test", doc, id],
    queryFn: ({ signal }) => api<PracticeTest>(path(doc, id), signal),
    retry: false,
  });
export const results = (doc: string, id: string) =>
  queryOptions({
    queryKey: ["practice", "results", doc, id],
    queryFn: ({ signal }) =>
      api<PracticeResults>(path(doc, id) + "/results", signal),
    retry: false,
  });
export function useSubmission(doc: string, id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationKey: ["submit", doc, id],
    networkMode: "always",
    mutationFn: (body: SubmitPractice) =>
      api<PracticeResults>(path(doc, id) + "/submit", undefined, body),
    onSuccess: (result) => {
      client.setQueryData(results(doc, id).queryKey, result);
      void client.invalidateQueries({ queryKey: history(doc).queryKey });
      void client.invalidateQueries({
        queryKey: assessment(doc, id).queryKey,
        refetchType: "none",
      });
    },
  });
}
export const setupKey = ["practice", "last-attempt"];
export interface Attempt {
  doc: string;
  type: PracticeSource["type"];
  selection: string;
  text: string;
  chat: string;
  count: string;
}
export function useGeneration(doc: string, parent?: string) {
  const client = useQueryClient(),
    navigate = useNavigate();
  const mutationKey = ["generate", doc, parent ?? "new"];
  const pending = useIsMutating({ mutationKey }) > 0;
  const list = useQuery({ ...history(doc), enabled: false });
  const generation = useMutation({
    mutationKey,
    networkMode: "always",
    mutationFn: (body: CreatePractice | null) =>
      api<PracticeTest>(
        parent ? path(doc, parent) + "/retest" : root(doc) + "/assessments",
        undefined,
        body,
      ),
    onSuccess: (test) => {
      client.setQueryData(assessment(doc, test.id).queryKey, test);
      if (!parent && client.getQueryData<Attempt>(setupKey)?.doc === doc)
        client.removeQueries({ queryKey: setupKey });
      void client.invalidateQueries({ queryKey: history(doc).queryKey });
      if (parent)
        void client.invalidateQueries({
          queryKey: results(doc, parent).queryKey,
        });
    },
    onError: async () => {
      await client.cancelQueries({ queryKey: history(doc).queryKey });
      await client
        .fetchQuery({ ...history(doc), staleTime: 0, networkMode: "always" })
        .catch(() => undefined);
      if (parent)
        void client.invalidateQueries({
          queryKey: results(doc, parent).queryKey,
        });
    },
  });
  const blocked = list.isError || list.isFetching;
  return {
    pending,
    error: generation.error,
    blocked,
    historyError: list.error,
    refresh: () => void list.refetch(),
    reset: generation.reset,
    existing: parent
      ? list.data?.find((t) => t.parentId === parent)
      : undefined,
    start: (body: CreatePractice | null) => {
      if (!doc || blocked || client.isMutating({ mutationKey })) return;
      generation.mutate(body, {
        onSuccess: (test) => navigate(testPath(doc, test.id)),
      });
    },
  };
}
