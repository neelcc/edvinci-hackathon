import { it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { PracticeGenerator } from "../practice/generator.js";
it.runIf(process.env.RUN_PRACTICE_LIVE === "1")(
    "generates and verifies a local Practice question",
    async () => {
        const excerpt =
            "The study lamp uses a red indicator when its battery is low. Charging the lamp turns the indicator green.";
        const chunkId = randomUUID();
        const questions = await new PracticeGenerator().generate(
            [
                {
                    chunkId,
                    evidenceId: chunkId,
                    excerpt,
                    rawText: excerpt,
                    contextualizedText: excerpt,
                    userId: "fixture",
                    documentId: randomUUID(),
                    revision: randomUUID(),
                    headings: [],
                    sourceItems: [],
                    pageNumbers: [1],
                    score: 1,
                },
            ],
            1,
            AbortSignal.timeout(180000),
        );
        expect(questions).toHaveLength(1);
        expect(excerpt).toContain(questions[0].citations[0].supportingText);
    },
    190000,
);
