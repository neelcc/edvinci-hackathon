import { randomUUID } from "node:crypto";
import { z } from "zod";
import error from "http-errors";
import { prisma } from "../config/database.js";
import { env } from "../config/env.js";
import { logger } from "../utils/logger.js";
import type { Prisma, RecallSession } from "../generated/prisma/client.js";
import { RetrievalService, ownedDocument, readyRevision } from "../learn/retrieval.service.js";
import { chunkPayload, type Evidence } from "../learn/contracts.js";
import { outline, resolveSection, evidence } from "../practice/sources.js";
import { RecallEvaluator } from "./evaluation.js";
import { turnSchema, type Turn } from "./gemini.js";

export type Owner = { userId: string; documentId: string };
export const lifetime = 12 * 60 * 1000;
function scopedEvidence(
    chunks: Awaited<ReturnType<RetrievalService["ordered"]>>,
    sectionId: string,
) {
    return chunks.filter(
        (c) =>
            c.sectionPath?.some(
                (h) => c.documentId + ":" + c.revision + ":" + h.reference === sectionId,
            ) && c.rawText.trim().length >= 8,
    );
}
function snapshot(chunk: Parameters<typeof evidence>[0], excerpt = chunk.rawText.trim()) {
    const item = evidence(chunk, excerpt);
    return { ...item, rawText: item.excerpt, contextualizedText: item.excerpt };
}
const columns = {
    id: true,
    documentId: true,
    revision: true,
    sectionId: true,
    topic: true,
    status: true,
    startedAt: true,
    endedAt: true,
    incomplete: true,
} as const;
const expired = () => ({ OR: [{ lease: null }, { leaseUntil: { lte: new Date() } }] });
const citation = chunkPayload
    .pick({
        chunkId: true,
        documentId: true,
        revision: true,
        headings: true,
        pageNumbers: true,
        sourceItems: true,
    })
    .extend({ evidenceId: z.string(), supportingText: z.string() });
const feedbackSchema = z.object({
    score: z.int().min(0).max(5),
    total: z.int().min(1).max(5),
    clarity: z.string(),
    revisionTopics: z.array(z.string()),
    findings: z
        .array(
            z.object({
                concept: z.string(),
                kind: z.enum(["correct", "missing", "misconception"]),
                studentQuote: z.string(),
                note: z.string(),
                citations: z.array(citation).min(1),
            }),
        )
        .min(1)
        .max(5),
});
function readStored<T>(schema: z.ZodType<T>, data: unknown): T {
    const parsed = schema.safeParse(data);
    if (!parsed.success) throw error(500, "Recall data is invalid.");
    return parsed.data;
}
export function publicSession(row: RecallSession) {
    const {
        id,
        documentId,
        revision,
        sectionId,
        topic,
        status,
        startedAt,
        endedAt,
        incomplete,
        turns,
        feedback,
    } = row;
    return {
        id,
        documentId,
        revision,
        sectionId,
        topic,
        status,
        startedAt,
        endedAt,
        incomplete,
        turns: readStored(z.array(turnSchema), turns),
        feedback: readStored(feedbackSchema.nullable(), feedback),
    };
}
export class RecallService {
    constructor(
        private retrieval = new RetrievalService(),
        private evaluator = new RecallEvaluator(),
    ) {}
    async list(owner: Owner) {
        await ownedDocument(owner.userId, owner.documentId);
        return prisma.recallSession.findMany({
            where: owner,
            select: columns,
            orderBy: { startedAt: "desc" },
        });
    }
    async find(owner: Owner, id: string) {
        const row = await prisma.recallSession.findFirst({ where: { ...owner, id } });
        if (!row) throw error(404, "Recall session not found.");
        return row;
    }
    async create(owner: Owner, clientId: string, selection: string) {
        if (!env.GOOGLE_API_KEY) throw error(503, "Gemini Live is not configured.");
        const { documentId, userId } = owner;
        const revision = readyRevision(await ownedDocument(userId, documentId));
        const existing = await prisma.recallSession.findUnique({
            where: { userId_clientId: { userId, clientId } },
        });
        if (existing) {
            if (existing.documentId !== documentId || existing.revision !== revision)
                throw error(409, "Start a new request for this topic.");
            if (existing.sectionId === selection) return existing;
        }
        const chunks = await this.retrieval.ordered(
            { ...owner, revision },
            AbortSignal.timeout(30000),
        );
        const section = resolveSection(selection, outline(chunks));
        if (existing) {
            if (existing.sectionId !== section.id) throw error(409, "Request already used.");
            return existing;
        }
        const scoped = scopedEvidence(chunks, section.id);
        logger.info("Recall source validated", {
            module: "recall",
            documentId,
            revision,
            chunks: scoped.length,
        });
        if (!scoped.length) throw error(422, "No supporting text for this topic.");
        const sources = Array.from({ length: Math.min(6, scoped.length) }, (_, i) => {
            const chunk = scoped[Math.floor((i * scoped.length) / Math.min(6, scoped.length))];
            return snapshot(chunk);
        });
        const row = await prisma.$transaction(async (tx) => {
            const [locked] = await tx.$queryRaw<
                { id: string }[]
            >`SELECT id FROM "Document" WHERE id=${documentId} AND "userId"=${userId} AND status='READY' AND revision=${revision} FOR UPDATE`;
            if (!locked) throw error(409, "Document revision changed.");
            const saved = await tx.recallSession.upsert({
                where: { userId_clientId: { userId, clientId } },
                update: {},
                create: {
                    ...owner,
                    clientId,
                    revision,
                    sectionId: section.id,
                    topic: section.path.join(" / "),
                    evidence: sources as Prisma.InputJsonValue,
                },
            });
            if (saved.documentId !== documentId || saved.sectionId !== section.id)
                throw error(409, "Request already used.");
            return saved;
        });
        logger.info("Recall session created", {
            module: "recall",
            sessionId: row.id,
            sources: sources.length,
        });
        return row;
    }
    async lookup(
        row: RecallSession,
        lease: string,
        sources: Evidence[],
        query: string,
        signal: AbortSignal,
    ) {
        if (sources.length >= 9) return null;
        const { userId, documentId, revision, sectionId } = row;
        if (readyRevision(await ownedDocument(userId, documentId)) !== revision)
            throw error(409, "Document revision changed.");
        const chunks = await this.retrieval.ordered({ userId, documentId, revision }, signal);
        const words = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu))];
        const candidates = scopedEvidence(chunks, sectionId)
            .filter((c) => !sources.some((s) => s.chunkId === c.chunkId))
            .map((c) => {
                const text = c.rawText.toLowerCase();
                const hits = words.map((w) => text.indexOf(w)).filter((i) => i >= 0);
                return { c, score: hits.length, start: Math.max(0, Math.min(...hits) - 240) };
            })
            .filter((c) => c.score)
            .sort((a, b) => b.score - a.score);
        const best = candidates[0];
        if (!best) return null;
        const item = snapshot(best.c, best.c.rawText.slice(best.start, best.start + 1000));
        signal.throwIfAborted();
        const saved = await prisma.recallSession.updateMany({
            where: {
                id: row.id,
                lease,
                status: "ACTIVE",
                document: { userId, revision, status: "READY" },
            },
            data: { evidence: [...sources, item] as Prisma.InputJsonValue },
        });
        if (!saved.count) throw error(409, "Session changed.");
        sources.push(item);
        logger.info("Recall evidence retrieved", {
            module: "recall",
            sessionId: row.id,
            sources: sources.length,
        });
        return item.excerpt;
    }
    async sweep() {
        const now = new Date();
        const stale = await prisma.recallSession.updateMany({
            where: { status: "ACTIVE", leaseUntil: { lte: now } },
            data: { status: "PAUSED", lease: null, leaseUntil: null, incomplete: true },
        });
        const ended = await prisma.recallSession.updateMany({
            where: { status: "PAUSED", startedAt: { lte: new Date(+now - lifetime) } },
            data: { status: "ENDED", endedAt: now },
        });
        if (stale.count || ended.count)
            logger.info("Recall abandoned sessions recovered", {
                module: "recall",
                paused: stale.count,
                ended: ended.count,
            });
    }
    async claim(owner: Owner, id: string) {
        const row = await this.find(owner, id);
        if (!env.GOOGLE_API_KEY) throw error(503, "Gemini Live is not configured.");
        if (Date.now() - row.startedAt.getTime() >= lifetime)
            throw error(410, "Session expired. End it for feedback.");
        const lease = randomUUID();
        const [session] = await prisma.$transaction(async (tx) => {
            await tx.$queryRaw`SELECT id FROM "user" WHERE id=${owner.userId} FOR UPDATE`;
            if (
                await tx.recallSession.findFirst({
                    where: {
                        userId: owner.userId,
                        status: "ACTIVE",
                        leaseUntil: { gt: new Date() },
                    },
                    select: { id: true },
                })
            )
                throw error(409, "Live session already active.");
            return tx.recallSession.updateManyAndReturn({
                where: {
                    ...owner,
                    id,
                    endedAt: null,
                    ...expired(),
                    document: { userId: owner.userId, status: "READY", revision: row.revision },
                },
                data: {
                    status: "ACTIVE",
                    lease,
                    leaseUntil: new Date(Date.now() + 30000),
                    ...(row.status === "ACTIVE" ? { incomplete: true } : {}),
                },
            });
        });
        if (!session) throw error(409, "Session already connected, ended or out of date.");
        return { session, lease };
    }
    async checkpoint(
        id: string,
        lease: string,
        turns: Turn[],
        incomplete: boolean,
        release: boolean,
        revision: string,
    ) {
        const updated = await prisma.recallSession.updateMany({
            where: {
                id,
                lease,
                status: "ACTIVE",
                leaseUntil: { gt: new Date() },
                ...(release ? {} : { document: { status: "READY", revision } }),
            },
            data: {
                turns,
                incomplete,
                ...(release
                    ? { lease: null, leaseUntil: null, status: "PAUSED" as const }
                    : { leaseUntil: new Date(Date.now() + 30000) }),
            },
        });
        if (!updated.count) throw error(409, "Recall connection lost.");
    }
    async finish(owner: Owner, id: string) {
        const row = await this.find(owner, id);
        if (row.status === "COMPLETED") return row;
        const lease = randomUUID();
        const [saved] = await prisma.recallSession.updateManyAndReturn({
            where: { ...owner, id, status: { not: "COMPLETED" }, ...expired() },
            data: {
                status: "ENDED",
                endedAt: row.endedAt ?? new Date(),
                ...(row.status === "ACTIVE" ? { incomplete: true } : {}),
                lease,
                leaseUntil: new Date(Date.now() + 120000),
            },
        });
        if (!saved) throw error(409, "Connection or evaluation still active. Try again shortly.");
        const started = performance.now();
        try {
            logger.info("Recall session ended", {
                module: "recall",
                sessionId: id,
                durationMs: +saved.endedAt! - +saved.startedAt,
            });
            logger.info("Recall evaluation started", { module: "recall", sessionId: id });
            const turns = readStored(z.array(turnSchema), saved.turns);
            const feedback = await this.evaluator.evaluate(
                saved.topic,
                saved.evidence as unknown as Evidence[],
                turns,
            );
            const completed = await prisma.recallSession.update({
                where: { id, lease },
                data: {
                    status: "COMPLETED",
                    lease: null,
                    leaseUntil: null,
                    incomplete:
                        saved.incomplete ||
                        !feedback ||
                        turns.some((t) => t.partial) ||
                        turns
                            .filter((t) => t.role === "student")
                            .map((t) => t.text)
                            .join("\n").length > 10000,
                    ...(feedback
                        ? {
                              feedback: readStored(
                                  feedbackSchema,
                                  feedback,
                              ) as Prisma.InputJsonValue,
                          }
                        : {}),
                },
            });
            logger.info("Recall evaluation completed", {
                module: "recall",
                sessionId: id,
                limited: completed.incomplete,
            });
            return completed;
        } catch (e) {
            logger.warn("Recall evaluation failed", { module: "recall", sessionId: id });
            await prisma.recallSession.updateMany({
                where: { id, lease },
                data: { lease: null, leaseUntil: null },
            });
            throw e;
        } finally {
            logger.info("Recall evaluation ended", {
                module: "recall",
                sessionId: id,
                durationMs: performance.now() - started,
            });
        }
    }
}
