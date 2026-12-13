import { ChatOllama } from "@langchain/ollama";
import { parsePartialJson } from "@langchain/core/output_parsers";
import createHttpError from "http-errors";
import { z } from "zod";
import { env } from "../config/env.js";
import { logger } from "../utils/logger.js";

export class InvalidModelOutput extends Error {}

export class OllamaIntegration {
    async structured<T>(
        stage: string,
        instruction: string,
        input: object,
        schema: z.ZodType<T>,
        signal: AbortSignal,
        onPartial?: (json: unknown) => void,
    ): Promise<T> {
        const log = logger.child({
            module: stage.startsWith("practice")
                ? "practice"
                : stage.startsWith("recall")
                  ? "recall"
                  : "learn",
            stage,
            model: env.OLLAMA_MODEL,
        });
        const started = performance.now();
        log.info("Invoking local model");
        const model = new ChatOllama({
            baseUrl: env.OLLAMA_BASE_URL,
            model: env.OLLAMA_MODEL,
            temperature: 0,
            numCtx: 16384,
            numPredict:
                stage === "generate" || stage === "practice-generate" || stage === "recall-evaluate"
                    ? 4096
                    : 1024,
            maxRetries: 0,
            fetch: (url, init) => fetch(url, { ...init, signal }),
            format: z.toJSONSchema(schema, { target: "draft-7" }),
        });
        let content = "";
        let finished = false;
        try {
            const stream = await model.stream(
                [
                    [
                        "system",
                        instruction +
                            " Output only the requested JSON. Never include private reasoning.",
                    ],
                    ["human", JSON.stringify({ stage, ...input })],
                ],
                { signal },
            );
            for await (const chunk of stream) {
                signal.throwIfAborted();
                finished ||=
                    (chunk.response_metadata.finish_reason ??
                        chunk.response_metadata.done_reason) === "stop";
                if (typeof chunk.content !== "string" || !chunk.content) continue;
                if (!content)
                    log.info("Local model first token", {
                        durationMs: performance.now() - started,
                    });
                content += chunk.content;
                if (onPartial && !/\\(?:u[\da-f]{0,3})?$/i.test(content))
                    onPartial(parsePartialJson(content));
            }
        } catch (error) {
            signal.throwIfAborted();
            throw createHttpError(502, "Local model unavailable or interrupted.");
        } finally {
            log.info("Local model invocation ended", { durationMs: performance.now() - started });
        }
        if (!finished) throw new InvalidModelOutput();
        try {
            return schema.parse(JSON.parse(content));
        } catch {
            throw new InvalidModelOutput();
        }
    }
}
