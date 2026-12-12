import { randomUUID } from "node:crypto";
import createHttpError from "http-errors";
import { prisma } from "../config/database.js";
import { env } from "../config/env.js";
import type { Document, IngestionJob, Prisma } from "../generated/prisma/client.js";
import { googleDriveService } from "../integrations/google-drive/google.services.js";
import { logger } from "../utils/logger.js";
import { sleep } from "../utils/sleep.js";
import { chunkDocument, type DocumentChunk } from "./docling.js";
import { driveRequest, getDriveMetadata } from "./drive.js";
import { indexBatch, finalizeIndex } from "./vectors.js";
import {
    deferDuringGeminiCooldown,
    embeddingBatch,
    embeddingModel,
    EmbeddingDeferred,
} from "./gemini.js";
import type { Logger } from "winston";
import { sharedEmbeddings } from "./embedding-budget.js";

const maxAttempts = 3;

export async function claimIngestionJob() {
    return prisma.$transaction(async (tx) => {
        const [job] = await tx.$queryRaw<IngestionJob[]>`
            WITH eligible AS (
                SELECT "documentId" FROM "IngestionJob"
                WHERE "nextAttemptAt" <= NOW()
                  AND ("lockedUntil" IS NULL OR "lockedUntil" <= NOW())
                ORDER BY "nextAttemptAt", "documentId"
                LIMIT 1 FOR UPDATE SKIP LOCKED
            )
            UPDATE "IngestionJob" AS job
            SET attempts = attempts + 1, "startedAt" = COALESCE(job."startedAt", CURRENT_TIMESTAMP), "lockedUntil" = NOW() + INTERVAL '12 minutes',
                "claimToken" = ${randomUUID()}
            FROM eligible
            WHERE job."documentId" = eligible."documentId"
            RETURNING job.*;
        `;
        if (!job) return;
        const doc = await tx.document.update({
            where: { id: job.documentId },
            data: { status: "PROCESSING", processingError: null },
        });
        return { job, doc };
    });
}

type Failure = { message: string; retry: boolean; deferred?: EmbeddingDeferred };
type Checkpoint = {
    revision: string;
    chunks: DocumentChunk[];
    offset: number;
    pendingVectors?: number[][];
};

const log = logger.child({ module: "ingestion" });

export async function finishIngestion(job: IngestionJob, error?: Failure) {
    return prisma.$transaction(async (tx) => {
        const where = { documentId: job.documentId, claimToken: job.claimToken };
        const deferred = error?.deferred;
        const retry = deferred || (error?.retry && job.attempts < maxAttempts);
        const retryAt = retry
            ? (deferred?.retryAt ?? new Date(Date.now() + 15_000 * 2 ** job.attempts))
            : undefined;
        const result = retryAt
            ? await tx.ingestionJob.updateMany({
                  where,
                  data: {
                      lockedUntil: null,
                      claimToken: null,
                      nextAttemptAt: retryAt,
                      ...(deferred ? { attempts: { decrement: 1 } } : {}),
                      ...(deferred && deferred.kind !== "pacing"
                          ? { throttleCount: { increment: 1 } }
                          : {}),
                  },
              })
            : await tx.ingestionJob.deleteMany({ where });
        if (!result.count) return;
        const status = retryAt ? "QUEUED" : error ? "FAILED" : "READY";
        await tx.document.update({
            where: { id: job.documentId },
            data: {
                status,
                processingError: deferred?.kind === "pacing" ? null : (error?.message ?? null),
            },
        });
        return { status, retryAt };
    });
}

class ClaimLost extends Error {}

async function saveCheckpoint(
    job: IngestionJob,
    state: Checkpoint,
    signal: AbortSignal,
    embedded = false,
) {
    signal.throwIfAborted();
    const saved = await prisma.ingestionJob.updateMany({
        where: {
            documentId: job.documentId,
            claimToken: job.claimToken,
            lockedUntil: { gt: new Date() },
        },
        data: {
            checkpoint: JSON.parse(JSON.stringify(state)) as Prisma.InputJsonValue,
            ...(embedded ? { throttleCount: 0 } : {}),
        },
    });
    if (!saved.count) throw new ClaimLost();
}

async function loadChunks(doc: Document, job: IngestionJob, signal: AbortSignal, jobLog: Logger) {
    const { drive } = await googleDriveService.authorize(doc.userId);
    const metadata = await getDriveMetadata(drive, doc.driveFileId, signal);
    jobLog.info("Reading Google Drive document", {
        transfer: metadata.format.exportMime ? "export" : "download",
    });
    const options = { responseType: "stream" as const, signal };
    const file = await driveRequest(() =>
        metadata.format.exportMime
            ? drive.files.export(
                  { fileId: doc.driveFileId, mimeType: metadata.format.exportMime },
                  options,
              )
            : drive.files.get(
                  { fileId: doc.driveFileId, alt: "media", supportsAllDrives: true },
                  options,
              ),
    );
    const chunks = await chunkDocument(
        file.data,
        metadata.format.format,
        metadata.format.extension,
        signal,
        jobLog,
    );
    const after = await getDriveMetadata(drive, doc.driveFileId, signal);
    if (
        after.driveModifiedAt.getTime() !== metadata.driveModifiedAt.getTime() ||
        after.mimeType !== metadata.mimeType
    ) {
        throw createHttpError(409, "The Drive file changed during processing. Retry the document.");
    }
    const updated = await prisma.document.updateMany({
        where: { id: doc.id, ingestionJob: { claimToken: job.claimToken } },
        data: {
            name: metadata.name,
            mimeType: metadata.mimeType,
            sizeBytes: metadata.sizeBytes,
            driveModifiedAt: metadata.driveModifiedAt,
        },
    });
    if (!updated.count) throw new ClaimLost();
    return chunks;
}

async function processDocument(
    doc: Document,
    job: IngestionJob,
    signal: AbortSignal,
    jobLog: Logger,
) {
    if (!env.GOOGLE_API_KEY)
        throw createHttpError(422, "Configure GOOGLE_API_KEY on the ingestion worker.");
    if (!doc.revision)
        throw createHttpError(422, "This document is missing a processing revision.");
    const revision = doc.revision;
    const target = { id: doc.id, userId: doc.userId, revision };
    let state = job.checkpoint as Checkpoint | null;
    if (state?.revision !== revision) {
        deferDuringGeminiCooldown();
        state = { revision, offset: 0, chunks: await loadChunks(doc, job, signal, jobLog) };
        await saveCheckpoint(job, state, signal);
    } else {
        jobLog.info("Resuming ingestion checkpoint", {
            indexedChunks: state.offset,
            chunkCount: state.chunks.length,
            pendingBatch: !!state.pendingVectors,
        });
    }

    let consecutiveThrottles = job.throttleCount;
    while (state.offset < state.chunks.length) {
        if (!state.pendingVectors) {
            const remaining = state.chunks.slice(
                state.offset,
                state.offset + env.GEMINI_EMBED_BATCH_SIZE,
            );
            const texts = embeddingBatch(remaining.map((chunk) => chunk.contextualizedText));
            const vectors = await sharedEmbeddings.embedDocuments(
                texts,
                signal,
                consecutiveThrottles,
            );
            state.pendingVectors = vectors;
            await saveCheckpoint(job, state, signal, true);
            consecutiveThrottles = 0;
            jobLog.info("Gemini embedding batch checkpointed", {
                offset: state.offset,
                batchSize: vectors.length,
            });
        }
        const vectors = state.pendingVectors;
        const chunks = state.chunks.slice(state.offset, state.offset + vectors.length);
        await indexBatch(target, chunks, vectors, signal);
        state.offset += vectors.length;
        delete state.pendingVectors;
        await saveCheckpoint(job, state, signal);
        jobLog.info("Qdrant batch indexed", {
            indexedChunks: state.offset,
            chunkCount: state.chunks.length,
        });
    }
    await finalizeIndex(target, state.chunks, signal);
    jobLog.info("Qdrant document index verified", { chunkCount: state.chunks.length });
}

export async function runIngestionOnce() {
    const claim = await claimIngestionJob();
    if (!claim) return false;
    const { doc, job } = claim;
    const started = Date.now();
    const jobLog = log.child({ jobId: job.documentId, documentId: doc.id });
    jobLog.info("Ingestion job claimed", { status: doc.status, attempt: job.attempts });
    let failure: Failure | undefined;
    try {
        if (job.attempts > maxAttempts) {
            throw createHttpError(
                422,
                "Ingestion stopped repeatedly before completion. Retry the document.",
            );
        }
        jobLog.info("Document processing started", { revision: doc.revision });
        await processDocument(doc, job, AbortSignal.timeout(8 * 60_000), jobLog);
    } catch (error) {
        if (error instanceof ClaimLost) {
            jobLog.warn("Ingestion claim expired");
            return true;
        }
        failure =
            error instanceof EmbeddingDeferred
                ? { message: error.message, retry: true, deferred: error }
                : {
                      message: createHttpError.isHttpError(error)
                          ? error.message
                          : "Document processing failed or timed out.",
                      retry: !createHttpError.isHttpError(error) || error.status >= 500,
                  };
    }

    const result = await finishIngestion(job, failure);
    if (!result) return true;
    const context = { status: result.status, attemptDurationMs: Date.now() - started };
    if (result.retryAt) {
        const kind = failure?.deferred?.kind;
        jobLog.log(kind === "pacing" ? "debug" : "warn", "Ingestion retry scheduled", {
            ...context,
            reason: failure?.message,
            kind,
            retryAt: result.retryAt.toISOString(),
            delayMs: Math.max(0, result.retryAt.getTime() - Date.now()),
        });
    } else if (failure) {
        jobLog.error("Ingestion failed", { ...context, reason: failure.message });
    } else {
        jobLog.info("Ingestion completed", {
            ...context,
            elapsedMs: Date.now() - (job.startedAt?.getTime() ?? started),
        });
    }
    return true;
}

if (import.meta.main) {
    log.info("Ingestion worker started", {
        embeddingModel,
        embeddingConcurrency: 1,
        batchSize: env.GEMINI_EMBED_BATCH_SIZE,
        requestsPerMinute: env.GEMINI_EMBED_RPM,
        estimatedTokensPerMinute: env.GEMINI_EMBED_TPM,
    });
    let queueUnavailable = false;
    while (true) {
        try {
            const worked = await runIngestionOnce();
            if (queueUnavailable) log.info("Ingestion queue available");
            queueUnavailable = false;
            if (worked) continue;
        } catch {
            if (!queueUnavailable) log.error("Ingestion queue temporarily unavailable");
            queueUnavailable = true;
        }
        await sleep(2000);
    }
}
