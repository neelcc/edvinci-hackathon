import error from "http-errors";
import { z } from "zod";
import type { IndexedChunk } from "../learn/retrieval.service.js";
import type { Evidence } from "../learn/contracts.js";

export const sourceSchema = z.discriminatedUnion("type", [
    z.strictObject({ type: z.literal("document") }),
    z.strictObject({ type: z.literal("section"), selection: z.string().trim().min(1).max(500) }),
    z.strictObject({ type: z.literal("conversation"), conversationId: z.uuid() }),
]);
export type Source = z.infer<typeof sourceSchema>;

export function outline(chunks: IndexedChunk[]) {
    const sections = new Map<
        string,
        {
            id: string;
            title: string;
            path: string[];
            firstChunk: number;
            lastChunk: number;
            pageNumbers: number[];
        }
    >();
    for (const chunk of chunks) {
        if (!chunk.sectionPath)
            throw error(409, "Reprocess this document to enable verified sections.");
        chunk.sectionPath.forEach(({ reference, title }, i) => {
            const id = chunk.documentId + ":" + chunk.revision + ":" + reference;
            const row = sections.get(id) ?? {
                id,
                title,
                path: chunk.sectionPath!.slice(0, i + 1).map((s) => s.title),
                firstChunk: chunk.chunkIndex,
                lastChunk: chunk.chunkIndex,
                pageNumbers: [],
            };
            row.lastChunk = chunk.chunkIndex;
            row.pageNumbers = [...new Set([...row.pageNumbers, ...chunk.pageNumbers])];
            sections.set(id, row);
        });
    }
    return [...sections.values()];
}

const clean = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
export function resolveSection(selection: string, sections: ReturnType<typeof outline>) {
    const term = clean(selection)
        .replace(/^(?:please )?(?:test|quiz) me (?:on|about) /, "")
        .replace(/[?.!]$/, "");
    const matches = sections.filter((s) => {
        const title = clean(s.title);
        return (
            s.id === selection ||
            title === term ||
            clean(s.path.join(" / ")) === term ||
            (/^(chapter|section|unit|part) \d+(?:\.\d+)*$/.test(term) &&
                title.startsWith(term) &&
                /^(?:\s|[:–—-]|\.(?!\d))/.test(title.slice(term.length))) ||
            title.replace(/^(?:(?:chapter|section|unit|part) )?\d+(?:\.\d+)*[.\s:–—-]+/, "") ===
                term
        );
    });
    if (matches.length !== 1) {
        const choices = (matches.length ? matches : sections)
            .slice(0, 6)
            .map((s) => s.path.join(" / ") + " (" + s.id + ")")
            .join(", ");
        throw error(
            422,
            (matches.length ? "Ambiguous section." : "Section not found.") +
                " Choose an outline ID. Available: " +
                (choices || "No verified sections. Try the entire document."),
        );
    }
    return matches[0];
}
export function evidence(chunk: IndexedChunk, excerpt = chunk.rawText): Evidence {
    return { ...chunk, score: 1, evidenceId: chunk.chunkId, excerpt: excerpt.slice(0, 1600) };
}
const citation = z.object({
    documentId: z.uuid(),
    revision: z.uuid(),
    chunkId: z.uuid(),
    supportingText: z.string().min(8),
});
export function fromCitations(chunks: IndexedChunk[], values: unknown[]) {
    const index = new Map(chunks.map((c) => [c.chunkId, c]));
    const found = new Map<string, Evidence>();
    for (const value of values) {
        const parsed = citation.safeParse(value);
        if (!parsed.success) continue;
        const c = parsed.data,
            chunk = index.get(c.chunkId);
        const text = c.supportingText.replace(/\s+/g, " ").trim();
        if (
            chunk &&
            chunk.documentId === c.documentId &&
            chunk.revision === c.revision &&
            (chunk.rawText.trim() || chunk.contextualizedText).replace(/\s+/g, " ").includes(text)
        )
            found.set(c.chunkId + text, evidence(chunk, text));
    }
    return [...found.values()];
}
