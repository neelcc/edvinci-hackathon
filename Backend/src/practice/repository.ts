import error from "http-errors";
import { prisma } from "../config/database.js";
import type { Question } from "./generator.js";
import type { Source } from "./sources.js";

export type Owner = { userId: string; documentId: string };
export type Answers = Record<string, string>;
const child = { retest: { select: { id: true } } };
const scope = ({ documentId, userId }: Owner) => ({ documentId, document: { userId } });

export class PracticeRepository {
    async citations(owner: Owner, id: string, revision: string) {
        const conversation = await prisma.conversation.findFirst({
            where: { ...owner, id },
            select: {
                messages: {
                    where: {
                        role: "ASSISTANT",
                        status: { in: ["ANSWERED", "PARTIALLY_ANSWERED"] },
                    },
                    select: { revision: true, citations: true },
                },
            },
        });
        if (!conversation) throw error(404, "Conversation not found.");
        if (conversation.messages.some((m) => m.revision !== revision))
            throw error(
                409,
                "Conversation contains evidence from another revision. Start a new conversation.",
            );
        return conversation.messages.flatMap((m) =>
            Array.isArray(m.citations) ? m.citations : [],
        );
    }
    async insert(
        owner: Owner,
        revision: string,
        source: Source,
        questions: Question[],
        threshold: number,
        parentId?: string,
    ) {
        const { userId, documentId } = owner;
        return prisma.$transaction(async (tx) => {
            const [doc] = await tx.$queryRaw<
                { id: string }[]
            >`SELECT id FROM "Document" WHERE id=${documentId} AND "userId"=${userId} AND status='READY' AND revision=${revision} FOR UPDATE`;
            if (!doc) throw error(409, "Document changed during generation.");
            if (
                parentId &&
                (await tx.assessment.findUnique({ where: { parentId }, select: { id: true } }))
            )
                throw error(409, "Retest already created.");
            return tx.assessment.create({
                data: {
                    documentId,
                    revision,
                    source,
                    questions,
                    count: questions.length,
                    threshold,
                    parentId,
                },
                include: child,
            });
        });
    }
    async get(owner: Owner, id: string) {
        const row = await prisma.assessment.findFirst({
            where: { ...scope(owner), id },
            include: child,
        });
        if (!row) throw error(404, "Assessment not found.");
        return row;
    }
    list(owner: Owner) {
        return prisma.assessment.findMany({
            where: scope(owner),
            orderBy: { createdAt: "desc" },
            select: {
                id: true,
                documentId: true,
                revision: true,
                status: true,
                count: true,
                score: true,
                threshold: true,
                source: true,
                createdAt: true,
                submittedAt: true,
                parentId: true,
                ...child,
            },
        });
    }
    async complete(owner: Owner, id: string, answers: Answers, score: number) {
        await prisma.assessment.updateMany({
            where: { ...scope(owner), id, status: "OPEN" },
            data: { status: "COMPLETED", answers, score, submittedAt: new Date() },
        });
        return this.get(owner, id);
    }
}
export type Row = Awaited<ReturnType<PracticeRepository["get"]>>;
