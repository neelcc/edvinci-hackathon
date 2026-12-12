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

export class RetrievalService {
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
                filter: {
                    must: Object.entries(scope).map(([key, value]) => ({ key, match: { value } })),
                },
            },
        );
        const parsed = pointResult.safeParse(response.body);
        if (
            !parsed.success ||
            parsed.data.result.points.some(
                ({ id, payload }) =>
                    payload.chunkId !== id ||
                    payload.userId !== userId ||
                    payload.documentId !== documentId ||
                    payload.revision !== revision,
            )
        ) {
            throw createHttpError(502, "Qdrant returned invalid document evidence.");
        }
        const chunks = parsed.data.result.points.map(({ score, payload }) => ({
            ...payload,
            score,
        }));
        log.info("Document evidence retrieved", {
            durationMs: Math.round(performance.now() - started),
            chunkCount: chunks.length,
            scores: chunks.map(({ score }) => Number(score.toFixed(4))),
        });
        return chunks;
    }
}
