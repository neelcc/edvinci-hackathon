import { z } from "zod";

export const statuses = ["ANSWERED", "PARTIALLY_ANSWERED", "INSUFFICIENT_EVIDENCE"] as const;
export type LearnStatus = (typeof statuses)[number];

const box = z.object({
    l: z.number(),
    t: z.number(),
    r: z.number(),
    b: z.number(),
    coord_origin: z.string().optional(),
});
const sourceItem = z.object({
    reference: z.string(),
    label: z.string().optional(),
    provenance: z
        .array(
            z.object({
                page_no: z.number().int().positive(),
                bbox: box.optional(),
                charspan: z.tuple([z.number(), z.number()]).optional(),
            }),
        )
        .optional(),
});
export const chunkPayload = z.object({
    chunkId: z.uuid(),
    userId: z.string(),
    documentId: z.uuid(),
    revision: z.uuid(),
    rawText: z.string(),
    contextualizedText: z.string(),
    headings: z.array(z.string()),
    pageNumbers: z.array(z.number().int().positive()),
    sourceItems: z.array(sourceItem),
});
export type RankedChunk = z.infer<typeof chunkPayload> & { score: number };
export type Evidence = RankedChunk & { evidenceId: string; excerpt: string };
export type Citation = {
    evidenceId: string;
    chunkId: string;
    documentId: string;
    revision: string;
    supportingText: string;
    headings: string[];
    pageNumbers: number[];
    sourceItems: z.infer<typeof sourceItem>[];
};
export type LearnAnswer = { status: LearnStatus; content: string; citations: Citation[] };
export type HistoryTurn = { role: "USER" | "ASSISTANT"; content: string };

export const refusal: LearnAnswer = {
    status: "INSUFFICIENT_EVIDENCE",
    content: "I couldn't find enough information about this topic in your selected document.",
    citations: [],
};

export const draftSchema = z.object({
    claims: z
        .array(
            z.object({
                text: z.string().trim().min(1).max(600),
                sources: z
                    .array(
                        z.object({
                            evidenceId: z.string(),
                            quote: z.string().trim().min(8).max(440),
                        }),
                    )
                    .min(1)
                    .max(3),
            }),
        )
        .max(7),
});
export type Draft = z.infer<typeof draftSchema>;
const normalize = (text: string) => text.replace(/\s+/gu, " ").trim();

export function resolveCitations(draft: Draft, evidence: Evidence[]): Citation[] | null {
    const byId = new Map(evidence.map((chunk) => [chunk.evidenceId, chunk]));
    const citations = new Map<string, Citation>();
    if (!draft.claims.length) return null;
    for (const claim of draft.claims) {
        for (const { evidenceId, quote } of claim.sources) {
            const supportingText = normalize(quote);
            const chunk = byId.get(evidenceId);
            if (!chunk || !normalize(chunk.excerpt).includes(supportingText)) return null;
            citations.set(evidenceId + ":" + quote, {
                evidenceId,
                chunkId: chunk.chunkId,
                documentId: chunk.documentId,
                revision: chunk.revision,
                supportingText,
                headings: chunk.headings,
                pageNumbers: chunk.pageNumbers,
                sourceItems: chunk.sourceItems,
            });
        }
    }
    return [...citations.values()];
}
