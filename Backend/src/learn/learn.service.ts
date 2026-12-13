import { randomUUID } from "node:crypto";
import createHttpError from "http-errors";
import { prisma } from "../config/database.js";
import type { Message, Prisma } from "../generated/prisma/client.js";
import { logger } from "../utils/logger.js";
import { LearnWorkflow } from "./learn.graph.js";
import { ownedDocument, readyRevision } from "./retrieval.service.js";

const log = logger.child({ module: "learn" });
const newest = [{ createdAt: "desc" }, { role: "desc" }, { id: "desc" }] as const;

function viewMessage(message: Message, activeRevision: string | null) {
    const stale = message.revision !== activeRevision;
    return {
        id: message.id,
        clientMessageId: message.clientMessageId,
        role: message.role,
        content: message.content,
        status: message.status,
        revision: message.revision,
        createdAt: message.createdAt,
        citationsStale: message.role === "ASSISTANT" && stale,
        citations: stale ? [] : (message.citations ?? []),
    };
}

export class LearnService {
    constructor(private readonly workflow = new LearnWorkflow()) {}

    async create(userId: string, documentId: string, title: string, requestId: string) {
        readyRevision(await ownedDocument(userId, documentId));
        const conversation = await prisma.conversation.create({
            data: { userId, documentId, title },
            select: { id: true, documentId: true, title: true, createdAt: true, updatedAt: true },
        });
        log.info("Learn conversation created", {
            requestId,
            documentId,
            conversationId: conversation.id,
        });
        return conversation;
    }

    async list(userId: string, documentId: string) {
        await ownedDocument(userId, documentId);
        return prisma.conversation.findMany({
            where: { userId, documentId },
            select: { id: true, title: true, documentId: true, createdAt: true, updatedAt: true },
            orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
            take: 100,
        });
    }

    private async conversation(userId: string, documentId: string, id: string) {
        const conversation = await prisma.conversation.findFirst({
            where: { id, documentId, userId, document: { userId } },
            select: { id: true, document: { select: { status: true, revision: true } } },
        });
        if (!conversation) throw createHttpError(404, "Conversation not found.");
        return conversation;
    }

    async history(userId: string, documentId: string, conversationId: string) {
        const conversation = await this.conversation(userId, documentId, conversationId);
        const messages = await prisma.message.findMany({
            where: { conversationId },
            orderBy: [...newest],
            take: 100,
        });
        const activeRevision =
            conversation.document.status === "READY" ? conversation.document.revision : null;
        return {
            activeRevision,
            messages: messages.reverse().map((message) => viewMessage(message, activeRevision)),
        };
    }

    async send(
        userId: string,
        documentId: string,
        conversationId: string,
        clientMessageId: string,
        question: string,
        requestId: string,
        clientSignal = new AbortController().signal,
        emit?: Parameters<LearnWorkflow["run"]>[3],
    ) {
        const started = performance.now();
        const requestLog = log.child({ requestId, documentId, conversationId });
        const token = randomUUID();
        let held = false;
        try {
            const conversation = await this.conversation(userId, documentId, conversationId);
            const revision = readyRevision(conversation.document);
            requestLog.info("Learn request authorized");
            const replay = async () => {
                const pair = await prisma.message.findMany({
                    where: { conversationId, clientMessageId },
                });
                const user = pair.find(({ role }) => role === "USER");
                const assistant = pair.find(({ role }) => role === "ASSISTANT");
                if (!user || !assistant) return null;
                if (user.content !== question)
                    throw createHttpError(
                        409,
                        "This message ID was already used for another question.",
                    );
                const current = await ownedDocument(userId, documentId);
                const active = current.status === "READY" ? current.revision : null;
                return {
                    messages: [viewMessage(user, active), viewMessage(assistant, active)],
                    replayed: true,
                };
            };
            const existing = await replay();
            if (existing) return existing;
            const claim = await prisma.conversation.updateMany({
                where: {
                    id: conversationId,
                    documentId,
                    userId,
                    OR: [{ leaseUntil: null }, { leaseUntil: { lte: new Date() } }],
                },
                data: { leaseToken: token, leaseUntil: new Date(Date.now() + 330_000) },
            });
            if (!claim.count)
                throw createHttpError(409, "This conversation is already answering a question.");
            held = true;
            const completed = await replay();
            if (completed) return completed;
            const history = await prisma.message.findMany({
                where: { conversationId, revision },
                orderBy: [...newest],
                take: 8,
                select: { role: true, content: true },
            });
            const signal = AbortSignal.any([clientSignal, AbortSignal.timeout(300_000)]);
            const { result } = await this.workflow.run(
                {
                    userId,
                    documentId,
                    revision,
                    question,
                    history: history
                        .reverse()
                        .map(({ role, content }) => ({ role, content: content.slice(0, 1000) })),
                },
                signal,
                requestLog,
                emit,
            );
            signal.throwIfAborted();
            const messages = await prisma.$transaction(async (tx) => {
                const [doc] = await tx.$queryRaw<{ id: string }[]>`
                    SELECT id FROM "Document"
                    WHERE id = ${documentId} AND "userId" = ${userId} AND status = 'READY' AND revision = ${revision}
                    FOR UPDATE
                `;
                if (!doc)
                    throw createHttpError(
                        409,
                        "The indexed document changed. Send your question again.",
                    );
                const release = await tx.conversation.updateMany({
                    where: {
                        id: conversationId,
                        leaseToken: token,
                        leaseUntil: { gt: new Date() },
                    },
                    data: { leaseToken: null, leaseUntil: null },
                });
                if (!release.count)
                    throw createHttpError(
                        409,
                        "The conversation request expired. Send your question again.",
                    );
                const base = { conversationId, revision, clientMessageId };
                const user = await tx.message.create({
                    data: { ...base, role: "USER", content: question },
                });
                const assistant = await tx.message.create({
                    data: {
                        ...base,
                        role: "ASSISTANT",
                        content: result.content,
                        status: result.status,
                        citations: result.citations as Prisma.InputJsonValue,
                    },
                });
                signal.throwIfAborted();
                return [user, assistant].map((message) => viewMessage(message, revision));
            });
            held = false;
            requestLog.info("Learn response persisted", {
                status: result.status,
                durationMs: Math.round(performance.now() - started),
            });
            return { messages, replayed: false };
        } catch (error) {
            const status = createHttpError.isHttpError(error) ? error.status : 500;
            requestLog.warn("Learn request failed", {
                status,
                durationMs: Math.round(performance.now() - started),
            });
            if (
                error instanceof Error &&
                (error.name === "AbortError" || error.name === "TimeoutError")
            ) {
                throw createHttpError(504, "Learn Mode timed out. Try again.");
            }
            throw error;
        } finally {
            requestLog.info(
                clientSignal.aborted ? "Learn request cancelled" : "Learn request ended",
                { durationMs: performance.now() - started },
            );
            if (held) {
                try {
                    await prisma.conversation.updateMany({
                        where: { id: conversationId, leaseToken: token },
                        data: { leaseToken: null, leaseUntil: null },
                    });
                } catch {
                    requestLog.warn("Learn conversation lease will expire");
                }
            }
        }
    }
}
