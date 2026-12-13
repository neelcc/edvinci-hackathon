import error from "http-errors";
import { env } from "../config/env.js";
import { logger } from "../utils/logger.js";
import { ownedDocument, readyRevision, RetrievalService } from "../learn/retrieval.service.js";
import { PracticeRepository, type Answers, type Owner, type Row } from "./repository.js";
import {
    outline,
    resolveSection,
    fromCitations,
    evidence,
    sourceSchema,
    type Source,
} from "./sources.js";
import { PracticeGenerator, type Question } from "./generator.js";

function questions(row: Row) {
    return row.questions as unknown as Question[];
}
function summary(row: Omit<Row, "questions" | "answers">) {
    const {
        id,
        documentId,
        revision,
        source,
        parentId,
        count,
        threshold,
        status,
        score,
        createdAt,
        submittedAt,
        retest,
    } = row;
    const percentage = score === null ? null : (100 * score) / count;
    const mastered = percentage === null ? null : percentage >= threshold;
    return {
        id,
        documentId,
        revision,
        source,
        parentId,
        count,
        threshold,
        status,
        score,
        createdAt,
        submittedAt,
        percentage,
        mastered,
        retestId: retest?.id ?? null,
        retestAvailable: mastered === false && !parentId && !retest,
    };
}
function view(row: Row) {
    return {
        ...summary(row),
        questions: questions(row).map(({ id, question, options, difficulty }) => ({
            id,
            question,
            options,
            difficulty,
        })),
    };
}
function results(row: Row) {
    if (row.status !== "COMPLETED") throw error(409, "Submit your answers first.");
    const answers = row.answers as Answers;
    const items = questions(row).map((q) => ({ ...q, selected: answers[q.id] }));
    return {
        ...summary(row),
        questions: items,
        missedConcepts: [
            ...new Set(items.filter((q) => q.correct !== q.selected).map((q) => q.concept)),
        ],
    };
}

export class PracticeService {
    constructor(
        private repo = new PracticeRepository(),
        private retrieval = new RetrievalService(),
        private generator = new PracticeGenerator(),
    ) {}
    async sections(owner: Owner, signal: AbortSignal) {
        const revision = readyRevision(await ownedDocument(owner.userId, owner.documentId));
        return {
            revision,
            sections: outline(await this.retrieval.ordered({ ...owner, revision }, signal)),
        };
    }
    async generate(owner: Owner, source: Source, count: number, signal: AbortSignal, parent?: Row) {
        const started = performance.now();
        const revision = readyRevision(await ownedDocument(owner.userId, owner.documentId));
        if (parent && parent.revision !== revision)
            throw error(409, "Document changed. Create a new assessment.");
        const citations =
            source.type === "conversation"
                ? await this.repo.citations(owner, source.conversationId, revision)
                : null;
        let chunks = await this.retrieval.ordered({ ...owner, revision }, signal);
        if (source.type === "section") {
            const section = resolveSection(source.selection, outline(chunks));
            source = { type: "section", selection: section.id };
            chunks = chunks.filter((c) =>
                c.sectionPath?.some(
                    (h) => owner.documentId + ":" + revision + ":" + h.reference === section.id,
                ),
            );
        }
        let pool = citations
            ? fromCitations(chunks, citations)
            : chunks.map((c) => evidence(c, c.rawText.trim() || c.contextualizedText.trim()));
        pool = pool.filter((c) => c.excerpt.trim().length >= 8);
        const previous = parent ? questions(parent) : [];
        const targets = parent ? results(parent).missedConcepts : [];
        if (parent) {
            const missed = results(parent).questions.filter((q) => q.correct !== q.selected);
            const ids = new Set(missed.flatMap((q) => q.citations.map((c) => c.chunkId)));
            pool = pool.filter((c) => ids.has(c.chunkId));
            count = targets.length;
        }
        if (!pool.length)
            throw error(422, "No verified evidence for this source. Choose another source.");
        logger.info("Practice source validated", {
            type: source.type,
            count,
            revision,
            durationMs: performance.now() - started,
        });
        // Interleave distant chunks to cover the document within the model context.
        if (pool.length > 8 && !parent) {
            const stride = Math.ceil(pool.length / 8);
            const groups = Array.from({ length: stride }, () => [] as typeof pool);
            pool.forEach((c, i) => groups[i % stride].push(c));
            pool = groups.flat();
        }
        const items = await this.generator.generate(pool, count, signal, previous, targets);
        signal.throwIfAborted();
        const row = await this.repo.insert(
            owner,
            revision,
            source,
            items,
            parent?.threshold ?? env.PRACTICE_THRESHOLD,
            parent?.id,
        );
        logger.info(parent ? "Practice retest created" : "Practice assessment created", {
            id: row.id,
            count,
            durationMs: performance.now() - started,
        });
        return view(row);
    }
    async list(owner: Owner) {
        await ownedDocument(owner.userId, owner.documentId);
        return (await this.repo.list(owner)).map(summary);
    }
    async get(owner: Owner, id: string) {
        return view(await this.repo.get(owner, id));
    }
    async results(owner: Owner, id: string) {
        return results(await this.repo.get(owner, id));
    }
    async submit(owner: Owner, id: string, answers: Answers) {
        const row = await this.repo.get(owner, id);
        if (row.status === "COMPLETED") return results(row);
        const items = questions(row);
        if (
            Object.keys(answers).length !== items.length ||
            items.some((q) => !q.options.some((o) => o.id === answers[q.id]))
        )
            throw error(400, "Provide one valid answer per question.");
        const score = items.filter((q) => q.correct === answers[q.id]).length;
        const saved = await this.repo.complete(owner, id, answers, score);
        logger.info("Practice graded", { id, score: saved.score, count: saved.count });
        return results(saved);
    }
    async retest(owner: Owner, id: string, signal: AbortSignal) {
        const row = await this.repo.get(owner, id);
        if (!summary(row).retestAvailable) throw error(409, "Retest unavailable.");
        return this.generate(owner, sourceSchema.parse(row.source), row.count, signal, row);
    }
}
