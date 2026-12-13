import createHttpError from "http-errors";
import { setTimeout as delay } from "node:timers/promises";
import type { Logger } from "winston";
import { z } from "zod";
import { prisma } from "../config/database.js";
import { env } from "../config/env.js";
import { sharedEmbeddings } from "../documents/embedding-budget.js";
import { EmbeddingDeferred } from "../documents/gemini.js";
import { collection, qdrant } from "../documents/vectors.js";
import { chunkPayload } from "./contracts.js";
import { rateLimitError } from "./gemini.integration.js";
import { logger } from "../utils/logger.js";

export async function ownedDocument(userId: string, documentId: string) {
    const doc = await prisma.document.findFirst({
        where: { id: documentId, userId },
        select: { id: true, status: true, revision: true },
    });
    if (!doc) throw createHttpError(404, "Document not found.");
    return doc;
}

export function readyRevision(doc: { status: string; revision: string | null }) {
    if (doc.status !== "READY" || !doc.revision)
        throw createHttpError(409, "The document must be ready for learning.");
    return doc.revision;
}

const pointResult = z.object({
    result: z.object({
        points: z.array(
            z.object({
                id: z.uuid(),
                score: z.number(),
                payload: chunkPayload,
            }),
        ),
    }),
});

const indexedChunk = chunkPayload.extend({
    chunkIndex: z.number().int().nonnegative(),
    sectionPath: z.array(z.object({ reference: z.string(), title: z.string() })).optional(),
});
export type IndexedChunk = z.infer<typeof indexedChunk>;
const pageSchema = z.object({
    result: z.object({
        points: z.array(z.object({ id: z.uuid(), payload: indexedChunk })),
        next_page_offset: z.uuid().nullish(),
    }),
});
type Scope = { userId: string; documentId: string; revision: string };
function filter(scope: Scope) {
    return { must: Object.entries(scope).map(([key, value]) => ({ key, match: { value } })) };
}
function outside(
    { id, payload }: { id: string; payload: z.infer<typeof chunkPayload> },
    scope: Scope,
) {
    return (
        payload.chunkId !== id ||
        payload.userId !== scope.userId ||
        payload.documentId !== scope.documentId ||
        payload.revision !== scope.revision
    );
}

export class RetrievalService {
    // Enumerate the revision without losing headings outside a semantic top-k.
    async ordered(scope: Scope, signal: AbortSignal) {
        const started = performance.now();
        const chunks: IndexedChunk[] = [];
        let offset: string | null | undefined;
        do {
            const response = await qdrant(collection + "/points/scroll", signal, "POST", {
                filter: filter(scope),
                offset,
                limit: 128,
                with_payload: true,
                with_vector: false,
            });
            const page = pageSchema.safeParse(response.body);
            if (!page.success || page.data.result.points.some((point) => outside(point, scope)))
                throw createHttpError(502, "Qdrant returned invalid document evidence.");
            chunks.push(...page.data.result.points.map((p) => p.payload));
            offset = page.data.result.next_page_offset;
        } while (offset);
        logger.info("Ordered document evidence retrieved", {
            chunkCount: chunks.length,
            durationMs: performance.now() - started,
        });
        return chunks.sort((a, b) => a.chunkIndex - b.chunkIndex);
    }
    constructor(private readonly embeddings = sharedEmbeddings) {}

    async retrieve(
        userId: string,
        documentId: string,
        query: string,
        signal: AbortSignal,
        log: Logger,
        expectedRevision?: string,
    ) {
        const revision = readyRevision(await ownedDocument(userId, documentId));
        if (expectedRevision && revision !== expectedRevision)
            throw createHttpError(409, "The indexed document changed. Send your question again.");
        let vector: number[];
        const embedStarted = performance.now();
        try {
            try {
                vector = await this.embeddings.embedQuery(
                    query,
                    AbortSignal.any([signal, AbortSignal.timeout(9_000)]),
                );
            } catch (error) {
                if (!(error instanceof EmbeddingDeferred) || error.kind !== "pacing") throw error;
                const wait = error.retryAt.getTime() - Date.now();
                if (wait > 5_300) throw error;
                await delay(Math.max(0, wait) + 20, undefined, { signal });
                vector = await this.embeddings.embedQuery(
                    query,
                    AbortSignal.any([signal, AbortSignal.timeout(9_000)]),
                );
            }
        } catch (error) {
            if (error instanceof EmbeddingDeferred)
                throw rateLimitError("embedding", error.retryAt);
            if (signal.aborted) throw createHttpError(504, "Learn Mode timed out. Try again.");
            if (createHttpError.isHttpError(error) && error.status === 422) {
                throw createHttpError(
                    503,
                    "Gemini embedding rejected the request. Check API access and quota.",
                );
            }
            throw error;
        }
        log.info("Query embedded", { durationMs: Math.round(performance.now() - embedStarted) });
        const started = performance.now();
        const scope = { userId, documentId, revision };
        const response = await qdrant(
            collection + "/points/query",
            AbortSignal.any([signal, AbortSignal.timeout(7_000)]),
            "POST",
            {
                query: vector,
                limit: env.LEARN_CANDIDATE_LIMIT,
                with_payload: true,
                with_vector: false,
                filter: filter(scope),
            },
        );
        const parsed = pointResult.safeParse(response.body);
        if (!parsed.success || parsed.data.result.points.some((point) => outside(point, scope))) {
            throw createHttpError(502, "Qdrant returned invalid document evidence.");
        }
        const chunks = parsed.data.result.points.map(({ score, payload }) => ({
            ...payload,
            score,
        }));

        console.log("--------------------------------------");

        console.log("Chunks retrieved:", chunks);

        console.log("--------------------------------------");

        logger.info("Document evidence retrieved", {
            durationMs: Math.round(performance.now() - started),
            chunkCount: chunks.length,
            scores: chunks.map(({ score }) => Number(score.toFixed(4))),
        });
        return chunks;
    }
}
