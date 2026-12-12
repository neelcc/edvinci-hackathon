import { dimensions } from "./gemini.js";
import createHttpError from "http-errors";
import { v5 as uuidv5 } from "uuid";
import { z } from "zod";
import { env } from "../config/env.js";
import type { DocumentChunk } from "./docling.js";

export const collection = "/collections/document_chunks_v1";

export async function qdrant(path: string, signal: AbortSignal, method = "GET", data?: unknown) {
    try {
        const response = await fetch(new URL(path, env.QDRANT_URL), {
            method,
            body: data === undefined ? undefined : JSON.stringify(data),
            headers: {
                "content-type": "application/json",
                ...(env.QDRANT_API_KEY ? { "api-key": env.QDRANT_API_KEY } : {}),
            },
            signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
        });
        if (!response.ok) {
            await response.body?.cancel();
            return { status: response.status, body: undefined };
        }
        return { status: response.status, body: (await response.json()) as unknown };
    } catch {
        throw createHttpError(502, "Qdrant is temporarily unavailable.");
    }
}

const collectionInfo = z.object({
    result: z.object({
        config: z.object({
            params: z.object({ vectors: z.object({ size: z.number(), distance: z.string() }) }),
        }),
        payload_schema: z.record(z.string(), z.object({ data_type: z.string() })),
    }),
});
const operation = z.object({ result: z.object({ status: z.literal("completed") }) });

async function ensureCollection(signal: AbortSignal) {
    let info = await qdrant(collection, signal);
    if (info.status === 404) {
        await qdrant(collection, signal, "PUT", {
            vectors: { size: dimensions, distance: "Cosine" },
        });
        info = await qdrant(collection, signal);
    }
    const parsed = collectionInfo.safeParse(info.body);
    if (!parsed.success) throw createHttpError(502, "Qdrant collection could not be initialized.");
    const { config, payload_schema } = parsed.data.result;
    if (config.params.vectors.size !== dimensions || config.params.vectors.distance !== "Cosine") {
        throw createHttpError(422, "Qdrant collection has incompatible vector settings.");
    }
    for (const key of ["userId", "documentId", "revision"]) {
        if (payload_schema[key]?.data_type === "keyword") continue;
        const added = await qdrant(collection + "/index?wait=true", signal, "PUT", {
            field_name: key,
            field_schema: "keyword",
        });
        if (!operation.safeParse(added.body).success)
            throw createHttpError(502, "Qdrant payload index creation failed.");
    }
}

type VectorDocument = { id: string; userId: string; revision: string };

function pointId(documentId: string, chunkIndex: number) {
    return uuidv5(String(chunkIndex), documentId);
}

export async function indexBatch(
    doc: VectorDocument,
    chunks: DocumentChunk[],
    vectors: number[][],
    signal: AbortSignal,
) {
    const points = chunks.map((chunk, index) => {
        const id = pointId(doc.id, chunk.chunkIndex);
        return {
            id,
            vector: vectors[index],
            payload: {
                ...chunk,
                chunkId: id,
                documentId: doc.id,
                userId: doc.userId,
                revision: doc.revision,
            },
        };
    });
    const path = collection + "/points?wait=true";
    let indexed = await qdrant(path, signal, "PUT", { points });
    if (indexed.status === 404) {
        await ensureCollection(signal);
        indexed = await qdrant(path, signal, "PUT", { points });
    }
    if (!operation.safeParse(indexed.body).success) {
        throw createHttpError(502, "Qdrant could not commit all document points.");
    }
}

export async function finalizeIndex(
    doc: VectorDocument,
    chunks: DocumentChunk[],
    signal: AbortSignal,
) {
    const must = [
        { key: "userId", match: { value: doc.userId } },
        { key: "documentId", match: { value: doc.id } },
    ];
    const ids = chunks.map((chunk) => pointId(doc.id, chunk.chunkIndex));
    const cleaned = await qdrant(collection + "/points/delete?wait=true", signal, "POST", {
        filter: { must, must_not: [{ has_id: ids }] },
    });
    if (!operation.safeParse(cleaned.body).success) {
        throw createHttpError(502, "Qdrant could not remove stale document points.");
    }

    const counted = await qdrant(collection + "/points/count", signal, "POST", {
        filter: {
            must: [...must, { key: "revision", match: { value: doc.revision } }, { has_id: ids }],
        },
        exact: true,
    });
    const count = z.object({ result: z.object({ count: z.number() }) }).safeParse(counted.body);
    if (!count.success || count.data.result.count !== chunks.length) {
        throw createHttpError(502, "Qdrant could not verify all expected document points.");
    }
}
