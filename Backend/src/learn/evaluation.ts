import type { LearnAnswer, RankedChunk } from "./contracts.js";

export type EvaluationCase = { question: string; relevantReferences: string[] };
export type EvaluationResult = {
    candidates: RankedChunk[];
    answer: LearnAnswer;
    scoredEvidence: RankedChunk[];
    retrievalMs: number;
    totalMs: number;
};

export async function evaluate(
    cases: EvaluationCase[],
    run: (item: EvaluationCase) => Promise<EvaluationResult>,
) {
    let positives = 0,
        negatives = 0,
        hits = 0,
        reciprocal = 0,
        falseRejections = 0;
    let rejected = 0,
        valid = 0,
        citations = 0,
        retrievalMs = 0,
        totalMs = 0;
    for (const item of cases) {
        const result = await run(item);
        const rank =
            result.candidates.findIndex((chunk) =>
                chunk.sourceItems.some(({ reference }) =>
                    item.relevantReferences.includes(reference),
                ),
            ) + 1;
        const refusal = result.answer.status === "INSUFFICIENT_EVIDENCE";
        if (item.relevantReferences.length) {
            positives++;
            if (rank > 0 && rank <= 3) hits++;
            if (rank > 0) reciprocal += 1 / rank;
            if (refusal) falseRejections++;
        } else {
            negatives++;
            if (refusal) rejected++;
        }
        for (const cite of result.answer.citations) {
            citations++;
            if (
                result.scoredEvidence.some(
                    (chunk) =>
                        chunk.chunkId === cite.chunkId &&
                        chunk.documentId === cite.documentId &&
                        chunk.revision === cite.revision &&
                        (chunk.rawText.trim() || chunk.contextualizedText.trim())
                            .slice(0, 3000)
                            .replace(/\s+/g, " ")
                            .includes(cite.supportingText.replace(/\s+/g, " ")),
                )
            )
                valid++;
        }
        retrievalMs += result.retrievalMs;
        totalMs += result.totalMs;
    }
    return {
        hitRateAt3: positives ? hits / positives : null,
        meanReciprocalRank: positives ? reciprocal / positives : null,
        citationValidity: citations ? valid / citations : null,
        outOfScopeRejection: negatives ? rejected / negatives : null,
        falseRejectionRate: positives ? falseRejections / positives : null,
        meanRetrievalMs: cases.length ? retrievalMs / cases.length : null,
        meanEndToEndMs: cases.length ? totalMs / cases.length : null,
    };
}
