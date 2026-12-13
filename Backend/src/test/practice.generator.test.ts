import { randomUUID } from "node:crypto";
import { it, expect, vi } from "vitest";
import { OllamaIntegration, InvalidModelOutput } from "../integrations/ollama.js";
import { PracticeGenerator } from "../practice/generator.js";

// Synthetic DevTown Bootcamp example. These facts belong to the fixture only.
const excerpt =
    "The DevTown Bootcamp lasted seven days. Its first workshop covered Python. The final assignment was a weather dashboard. The only platform used for live sessions was Zoom.";
const chunkId = randomUUID();
const source = {
    chunkId,
    evidenceId: chunkId,
    documentId: randomUUID(),
    revision: randomUUID(),
    userId: "fixture",
    excerpt,
    rawText: excerpt,
    contextualizedText: excerpt,
    score: 1,
    headings: ["DevTown Bootcamp"],
    pageNumbers: [3],
    sourceItems: [],
};
const duration = {
    question: "How long did the DevTown Bootcamp last?",
    options: ["Seven days", "Two days", "Five days", "Ten days"],
    correct: "A",
    concept: "duration",
    source: 0,
    difficulty: "easy",
    quote: "The DevTown Bootcamp lasted seven days.",
    explanation: "The stated duration was seven days.",
};
const platform = {
    ...duration,
    question: "Which platform hosted the DevTown Bootcamp live sessions?",
    options: ["Teams", "Zoom", "Meet", "Webex"],
    correct: "B",
    concept: "platform",
    quote: "The only platform used for live sessions was Zoom.",
    explanation: "Zoom was the only platform used for live sessions.",
};
const first = {
    item: 0,
    options: { A: "CORRECT", B: "WRONG", C: "WRONG", D: "WRONG" },
    grounding: "SUPPORTED",
    duplicateOf: "NONE",
};
const second = { ...first, item: 1, options: { ...first.options, A: "WRONG", B: "CORRECT" } };

function run(count: number, reply: (stage: string, input: Record<string, unknown>) => unknown) {
    const model = new OllamaIntegration();
    vi.spyOn(model, "structured").mockImplementation(async (stage, _instruction, input, schema) => {
        const parsed = schema.safeParse(reply(stage, input as Record<string, unknown>));
        if (!parsed.success) throw new InvalidModelOutput();
        return parsed.data;
    });
    return new PracticeGenerator(model).generate([source], count, AbortSignal.timeout(5000));
}

it("accepts separate facts about the same DevTown Bootcamp without revealing the keys", async () => {
    const result = await run(2, (stage, input) => {
        if (stage === "practice-generate") return { items: [duration, platform] };
        expect(input.avoid).toEqual([]);
        for (const item of input.items as object[]) expect(item).not.toHaveProperty("correct");
        return { checks: [first, second] };
    });
    expect(result.map((q) => q.correct)).toEqual(["A", "B"]);
    expect(result[1].citations[0]).toMatchObject({
        chunkId,
        supportingText: platform.quote,
        pageNumbers: [3],
    });
});

it("repairs only the ambiguous DevTown question and verifies the replacement", async () => {
    const ambiguous = {
        ...duration,
        options: ["Seven days", "A full week", "Two weeks", "Ten days"],
    };

    let batches = 0,
        reviews = 0;

    const result = await run(2, (stage, input) => {
        if (stage === "practice-generate") {
            if (++batches === 1) return { items: [platform, ambiguous] };
            expect(input.avoid).toEqual([platform.question]);
            expect(input.repairs).toEqual([{ draft: ambiguous, reason: "MULTIPLE_CORRECT" }]);
            return { items: [duration] };
        }
        if (++reviews === 1)
            return {
                checks: [
                    { ...second, item: 0 },
                    { ...first, item: 1, options: { ...first.options, B: "CORRECT" } },
                ],
            };
        expect(input.items).toHaveLength(1);
        return { checks: [first] };
    });
    expect(result.map((q) => q.question)).toEqual([platform.question, duration.question]);
    expect([batches, reviews]).toEqual([2, 2]);
});

it("requires a fresh fact when an earlier question is paraphrased", async () => {
    const repeated = { ...duration, question: "What was the duration of the DevTown Bootcamp?" };
    const result = await run(2, (stage, input) => {
        if (stage === "practice-review")
            return {
                checks:
                    (input.items as unknown[]).length === 2
                        ? [first, { ...first, item: 1, duplicateOf: "Q0" }]
                        : [{ ...second, item: 0 }],
            };
        if (!input.attempt) return { items: [duration, repeated] };
        expect(input.repairs).toEqual([
            { draft: repeated, reason: "PARAPHRASE", duplicateOf: "Q0" },
        ]);
        return { items: [platform] };
    });
    expect(result.map((q) => q.question)).toEqual([duration.question, platform.question]);
});

it.each([
    ["WRONG_KEY", { ...second, item: 0 }],
    ["NO_CORRECT_OPTION", { ...first, options: { ...first.options, A: "WRONG" } }],
    ["AMBIGUOUS_DISTRACTOR", { ...first, options: { ...first.options, C: "UNCLEAR" } }],
    ["UNSUPPORTED_EXPLANATION", { ...first, grounding: "UNSUPPORTED_EXPLANATION" }],
    ["REVIEW_ORDER", { ...first, item: 1 }],
] as const)("fails closed after two repairs for %s", async (reason, check) => {
    let batches = 0;
    await expect(
        run(1, (stage, input) => {
            if (stage === "practice-review") return { checks: [check] };
            if (batches++) expect(input.repairs).toMatchObject([{ reason }]);
            return { items: [duration] };
        }),
    ).rejects.toMatchObject({ status: 422 });
    expect(batches).toBe(3);
});

it("rejects equivalent durations before invoking the reviewer", async () => {
    const ambiguous = { ...duration, options: ["Seven days", "One week", "Two weeks", "Ten days"] };
    await expect(
        run(1, (stage, input) => {
            expect(stage).toBe("practice-generate");
            if (input.attempt)
                expect(input.repairs).toMatchObject([{ reason: "DUPLICATE_OPTIONS" }]);
            return { items: [ambiguous] };
        }),
    ).rejects.toMatchObject({ status: 422 });
});

it("does not accept a self-reference as a duplicate verdict", async () => {
    await expect(
        run(1, (stage) =>
            stage === "practice-generate"
                ? { items: [duration] }
                : { checks: [{ ...first, duplicateOf: "Q0" }] },
        ),
    ).rejects.toMatchObject({ status: 502 });
});

it("never treats a legacy supported/unique verdict as proof", async () => {
    await expect(
        run(1, (stage) =>
            stage === "practice-generate"
                ? { items: [duration] }
                : { checks: [{ answer: "A", supported: true, unique: false }] },
        ),
    ).rejects.toMatchObject({ status: 502 });
});
