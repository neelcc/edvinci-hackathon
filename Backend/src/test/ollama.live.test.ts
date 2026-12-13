import { it, expect } from "vitest";
import { LearnWorkflow } from "../learn/learn.graph.js";
import { logger } from "../utils/logger.js";
import { RetrievalService } from "../learn/retrieval.service.js";
import { randomUUID } from "node:crypto";

it.runIf(process.env.RUN_OLLAMA_TESTS === "1")(
    "streams and grounds an explanation with the installed model",
    async () => {
        const userId = randomUUID(),
            documentId = randomUUID(),
            revision = randomUUID();
        const text =
            "The study lamp uses a red indicator when its battery is low. Charging the lamp turns the indicator green.";
        class FixtureRetrieval extends RetrievalService {
            override async retrieve() {
                return [
                    {
                        userId,
                        documentId,
                        revision,
                        chunkId: randomUUID(),
                        score: 1,
                        rawText: text,
                        contextualizedText: text,
                        headings: [],
                        pageNumbers: [1],
                        sourceItems: [],
                    },
                ];
            }
        }
        const workflow = new LearnWorkflow(new FixtureRetrieval());
        const input = {
            userId,
            documentId,
            revision,
            history: [],
            question: "What does the study lamp's red indicator mean?",
        };
        const signal = AbortSignal.timeout(300000);
        let fragments = 0;
        const result = await workflow.run(input, signal, logger, (event) => {
            if (event === "token") fragments++;
        });
        expect(fragments).toBeGreaterThan(1);
        expect(result.result.content.toLowerCase()).toMatch(/low|deplet/);
        expect(result.result.status).not.toBe("INSUFFICIENT_EVIDENCE");
        expect(result.result.citations.length).toBeGreaterThan(0);
        const follow = await workflow.run(
            {
                ...input,
                question: "What happens to it during charging?",
                history: [
                    { role: "USER", content: input.question },
                    { role: "ASSISTANT", content: result.result.content },
                ],
            },
            signal,
            logger,
        );
        expect(follow.result.content.toLowerCase()).toContain("green");
        const unsupported = await workflow.run(
            { ...input, question: "What is the population of Tokyo?" },
            signal,
            logger,
        );
        expect(unsupported.result.status).toBe("INSUFFICIENT_EVIDENCE");
    },
    310000,
);
