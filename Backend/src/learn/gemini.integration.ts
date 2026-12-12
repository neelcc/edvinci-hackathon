import createHttpError from "http-errors";
import { z } from "zod";
import { env } from "../config/env.js";
import { EmbeddingDeferred, responseError } from "../documents/gemini.js";

export function rateLimitError(stage: "embedding" | "generation", until: Date) {
    return createHttpError(
        429,
        "Gemini " + stage + " is temporarily rate limited. Try again later.",
        {
            headers: {
                "Retry-After": String(
                    Math.max(1, Math.ceil((until.getTime() - Date.now()) / 1000)),
                ),
            },
        },
    );
}

export class InvalidModelOutput extends Error {}

const candidate = z.object({
    candidates: z
        .array(
            z.object({
                finishReason: z.literal("STOP"),
                content: z.object({
                    parts: z.array(
                        z.object({ text: z.string().optional(), thought: z.boolean().optional() }),
                    ),
                }),
            }),
        )
        .nonempty(),
});

type Stage = "resolve" | "assess" | "generate" | "verify";

export class LearnGemini {
    private blockedUntil = 0;
    private inFlight = false;

    async structured<T>(
        stage: Stage,
        instruction: string,
        input: object,
        schema: z.ZodType<T>,
        signal: AbortSignal,
    ): Promise<T> {
        if (!env.GOOGLE_API_KEY)
            throw createHttpError(503, "Learn Mode requires a configured Gemini API key.");
        if (this.blockedUntil > Date.now())
            throw rateLimitError("generation", new Date(this.blockedUntil));
        if (this.inFlight) throw rateLimitError("generation", new Date(Date.now() + 2_000));
        signal.throwIfAborted();
        this.inFlight = true;
        try {
            const { $schema, ...responseJsonSchema } = z.toJSONSchema(schema, {
                target: "draft-7",
                override: ({ jsonSchema }) => {
                    delete jsonSchema.minLength;
                    delete jsonSchema.maxLength;
                },
            });
            let response: Response;
            try {
                response = await fetch(
                    "https://generativelanguage.googleapis.com/v1beta/models/" +
                        env.LEARN_GENERATION_MODEL +
                        ":generateContent",
                    {
                        method: "POST",
                        signal: AbortSignal.any([signal, AbortSignal.timeout(16_000)]),
                        headers: {
                            "content-type": "application/json",
                            "x-goog-api-key": env.GOOGLE_API_KEY,
                        },
                        body: JSON.stringify({
                            systemInstruction: { parts: [{ text: instruction }] },
                            contents: [
                                {
                                    role: "user",
                                    parts: [{ text: JSON.stringify({ stage, ...input }) }],
                                },
                            ],
                            generationConfig: {
                                responseMimeType: "application/json",
                                responseJsonSchema,
                                maxOutputTokens: stage === "generate" ? 4096 : 1536,
                            },
                        }),
                    },
                );
            } catch {
                throw createHttpError(502, "Gemini generation timed out or is unavailable.");
            }
            if (!response.ok) {
                const error = await responseError(response, 0);
                if (error instanceof EmbeddingDeferred) {
                    this.blockedUntil = error.retryAt.getTime();
                    throw rateLimitError("generation", error.retryAt);
                }
                if (response.status >= 500)
                    throw createHttpError(502, "Gemini generation is temporarily unavailable.");
                throw createHttpError(
                    503,
                    "Gemini generation rejected the request. Check model availability and API access.",
                );
            }
            const parsed = candidate.safeParse(await response.json().catch(() => undefined));
            if (!parsed.success) throw new InvalidModelOutput();
            const text = parsed.data.candidates[0].content.parts
                .filter((part) => !part.thought)
                .map((part) => part.text ?? "")
                .join("");
            let json: unknown;
            try {
                json = JSON.parse(text);
            } catch {
                throw new InvalidModelOutput();
            }
            const output = schema.safeParse(json);
            if (!output.success) throw new InvalidModelOutput();
            return output.data;
        } finally {
            this.inFlight = false;
        }
    }
}
