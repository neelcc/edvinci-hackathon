import { Embeddings } from "@langchain/core/embeddings";
import createHttpError from "http-errors";
import { z } from "zod";
import { env } from "../config/env.js";

export const embeddingModel = "gemini-embedding-001";
export const dimensions = 3072;
const inputTokenLimit = 2048;
const minute = 60_000;
const pacificDate = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "numeric",
    day: "numeric",
});

export class EmbeddingDeferred extends Error {
    constructor(
        readonly kind: "pacing" | "throttled" | "daily_quota",
        readonly retryAt: Date,
    ) {
        super(
            kind === "daily_quota"
                ? "Gemini daily quota exhausted."
                : kind === "throttled"
                  ? "Gemini temporarily throttled embedding requests."
                  : "Waiting for the worker's Gemini request budget.",
        );
    }
}

function nextPacificMidnight(now: number) {
    const today = pacificDate.format(now);
    let low = now;
    let high = now + 26 * 60 * minute;
    while (high - low > 1_000) {
        const mid = Math.floor((low + high) / 2);
        if (pacificDate.format(mid) === today) low = mid;
        else high = mid;
    }
    return high + 5_000;
}

// Byte length is a conservative proxy, capped at the model's maximum accepted tokens.
function inputCost(text: string) {
    return Math.min(inputTokenLimit, Buffer.byteLength(text, "utf8"));
}

export function embeddingBatch(texts: string[]) {
    let tokens = 0;
    return texts
        .slice(0, Math.min(env.GEMINI_EMBED_BATCH_SIZE, env.GEMINI_EMBED_RPM))
        .filter((text, index) => {
            tokens += inputCost(text);
            if (index === 0 && tokens > env.GEMINI_EMBED_TPM) {
                throw createHttpError(
                    422,
                    "GEMINI_EMBED_TPM is too low for an individual document chunk.",
                );
            }
            return tokens <= env.GEMINI_EMBED_TPM;
        });
}

const providerError = z.object({
    error: z.object({
        details: z
            .array(
                z.object({
                    "@type": z.string(),
                    retryDelay: z.string().optional(),
                    violations: z
                        .array(
                            z.object({
                                quotaId: z.string().optional(),
                                quotaMetric: z.string().optional(),
                                quotaValue: z.union([z.string(), z.number()]).optional(),
                            }),
                        )
                        .optional(),
                    reason: z.string().optional(),
                }),
            )
            .optional(),
    }),
});
const responseSchema = z.object({
    embeddings: z.array(z.object({ values: z.array(z.number()).length(dimensions) })),
});

export async function responseError(response: Response, consecutiveThrottles: number) {
    const parsed = providerError.safeParse(await response.json().catch(() => undefined));
    const details = parsed.success ? (parsed.data.error.details ?? []) : [];
    if (response.status !== 429) {
        if (
            [401, 403].includes(response.status) ||
            details.some(({ reason }) => reason?.startsWith("API_KEY_"))
        ) {
            return createHttpError(
                422,
                "Gemini authentication or permission failed. Check GOOGLE_API_KEY and project access.",
            );
        }
        if (response.status >= 500 || response.status === 408) {
            return createHttpError(502, "Gemini embedding service is temporarily unavailable.");
        }
        return createHttpError(
            422,
            "Gemini permanently rejected the embedding request. Check model access and input limits.",
        );
    }

    const violations = details
        .filter((item) => item["@type"].endsWith("/google.rpc.QuotaFailure"))
        .flatMap((item) => item.violations ?? []);
    if (violations.some(({ quotaValue }) => quotaValue === 0 || quotaValue === "0")) {
        return createHttpError(
            422,
            "The Gemini project has a zero quota for this model. Check project access in AI Studio.",
        );
    }
    const daily = violations.some(({ quotaId, quotaMetric }) =>
        /per[_ -]?day|daily/i.test((quotaId ?? "") + " " + (quotaMetric ?? "")),
    );
    const now = Date.now();
    const header = response.headers.get("retry-after")?.trim();
    const headerTime =
        header && /^\d+$/.test(header) ? now + Number(header) * 1000 : Date.parse(header ?? "");
    const providerTime = Math.max(
        Number.isFinite(headerTime) && headerTime <= 8.64e15 ? headerTime : 0,
        ...details
            .filter((item) => item["@type"].endsWith("/google.rpc.RetryInfo"))
            .map(({ retryDelay }) => {
                const seconds = /^([0-9]+(?:\.[0-9]+)?)s$/.exec(retryDelay ?? "");
                const time = now + Number(seconds?.[1]) * 1000;
                return Number.isFinite(time) && time <= 8.64e15 ? time : 0;
            }),
    );
    const fallback = Math.min(15 * minute, 30_000 * 2 ** Math.min(5, consecutiveThrottles));
    const delay =
        providerTime > now
            ? providerTime
            : now + Math.floor(fallback * (0.5 + Math.random() * 0.5));
    return new EmbeddingDeferred(
        daily ? "daily_quota" : "throttled",
        new Date(daily ? Math.max(delay, nextPacificMidnight(now)) : delay),
    );
}

type Reservation = { time: number; requests: number; tokens: number };
let recent: Reservation[] = [];
let nextStart = 0;
let cooldownUntil = 0;
let inFlight = false;

export function deferDuringGeminiCooldown() {
    if (cooldownUntil > Date.now()) throw new EmbeddingDeferred("pacing", new Date(cooldownUntil));
}

function reserve(texts: string[]) {
    const now = Date.now();
    deferDuringGeminiCooldown();
    if (inFlight) throw new EmbeddingDeferred("pacing", new Date(now + 2_000));
    if (nextStart > now) throw new EmbeddingDeferred("pacing", new Date(nextStart));

    recent = recent.filter(({ time }) => time > now - minute);
    const tokens = texts.reduce((total, text) => total + inputCost(text), 0);
    let usedRequests = recent.reduce((total, entry) => total + entry.requests, texts.length);
    let usedTokens = recent.reduce((total, entry) => total + entry.tokens, tokens);
    for (const entry of recent) {
        if (usedRequests <= env.GEMINI_EMBED_RPM && usedTokens <= env.GEMINI_EMBED_TPM) break;
        usedRequests -= entry.requests;
        usedTokens -= entry.tokens;
        if (usedRequests <= env.GEMINI_EMBED_RPM && usedTokens <= env.GEMINI_EMBED_TPM) {
            throw new EmbeddingDeferred("pacing", new Date(entry.time + minute));
        }
    }
    recent.push({ time: now, requests: texts.length, tokens });
    nextStart =
        now +
        Math.ceil(
            minute * Math.max(texts.length / env.GEMINI_EMBED_RPM, tokens / env.GEMINI_EMBED_TPM),
        );
    inFlight = true;
}

// The stock Google adapter swallows rejected batch responses. Use the LangChain
// interface with one abortable HTTP attempt so the PostgreSQL queue owns retries.
export class GeminiEmbeddings extends Embeddings {
    constructor(
        private readonly sharedBudget?: {
            reserve(requests: number, tokens: number): Promise<void>;
            cooldown(until: Date): Promise<void>;
        },
    ) {
        super({ maxRetries: 0, maxConcurrency: 1 });
    }

    async embedQuery(text: string, signal?: AbortSignal): Promise<number[]> {
        return (await this.embedDocuments([text], signal))[0];
    }

    async embedDocuments(
        texts: string[],
        signal?: AbortSignal,
        consecutiveThrottles = 0,
    ): Promise<number[][]> {
        const apiKey = env.GOOGLE_API_KEY;
        if (!apiKey)
            throw createHttpError(422, "Configure GOOGLE_API_KEY on the ingestion worker.");
        if (!texts.length || embeddingBatch(texts).length !== texts.length) {
            throw createHttpError(422, "Embedding batch exceeds the configured worker budget.");
        }
        signal?.throwIfAborted();
        reserve(texts);
        try {
            await this.sharedBudget?.reserve(
                texts.length,
                texts.reduce((sum, text) => sum + inputCost(text), 0),
            );
            signal?.throwIfAborted();
            const model = "models/" + embeddingModel;
            const timeout = AbortSignal.timeout(45_000);
            const response = await fetch(
                "https://generativelanguage.googleapis.com/v1beta/" + model + ":batchEmbedContents",
                {
                    method: "POST",
                    headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
                    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
                    body: JSON.stringify({
                        requests: texts.map((text) => ({
                            model,
                            content: { parts: [{ text }] },
                            outputDimensionality: dimensions,
                        })),
                    }),
                },
            );
            if (!response.ok) {
                const error = await responseError(response, consecutiveThrottles);
                if (error instanceof EmbeddingDeferred) {
                    cooldownUntil = error.retryAt.getTime();
                    await this.sharedBudget?.cooldown(error.retryAt);
                }
                throw error;
            }
            const result = responseSchema.safeParse(await response.json());
            if (!result.success || result.data.embeddings.length !== texts.length) {
                throw createHttpError(
                    502,
                    "Gemini returned invalid embedding dimensions or an incomplete batch.",
                );
            }
            return result.data.embeddings.map(({ values }) => values);
        } catch (error) {
            if (error instanceof EmbeddingDeferred || createHttpError.isHttpError(error))
                throw error;
            throw createHttpError(502, "Gemini embedding request failed or timed out.");
        } finally {
            inFlight = false;
        }
    }
}
