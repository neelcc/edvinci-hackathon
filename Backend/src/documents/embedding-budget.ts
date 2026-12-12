import { prisma } from "../config/database.js";
import { env } from "../config/env.js";
import { EmbeddingDeferred, embeddingModel, GeminiEmbeddings } from "./gemini.js";

type Usage = { time: number; requests: number; tokens: number };

export const sharedEmbeddings = new GeminiEmbeddings({
    async reserve(requests, tokens) {
        const retryAt = await prisma.$transaction(async (tx) => {
            await tx.$executeRaw`
                INSERT INTO "EmbeddingBudget" ("id", "window")
                VALUES (${embeddingModel}, '[]'::jsonb) ON CONFLICT DO NOTHING
            `;
            const [budget] = await tx.$queryRaw<{ window: Usage[]; blockedUntil: Date | null }[]>`
                SELECT "window", "blockedUntil" FROM "EmbeddingBudget" WHERE id = ${embeddingModel} FOR UPDATE
            `;
            const now = Date.now();
            if (budget.blockedUntil && budget.blockedUntil.getTime() > now)
                return budget.blockedUntil;
            const recent = budget.window.filter(({ time }) => time > now - 60_000);
            let totalRequests = requests + recent.reduce((sum, usage) => sum + usage.requests, 0);
            let totalTokens = tokens + recent.reduce((sum, usage) => sum + usage.tokens, 0);
            for (const entry of recent) {
                if (totalRequests <= env.GEMINI_EMBED_RPM && totalTokens <= env.GEMINI_EMBED_TPM)
                    break;
                totalRequests -= entry.requests;
                totalTokens -= entry.tokens;
                if (totalRequests <= env.GEMINI_EMBED_RPM && totalTokens <= env.GEMINI_EMBED_TPM) {
                    return new Date(entry.time + 60_000);
                }
            }
            await tx.embeddingBudget.update({
                where: { id: embeddingModel },
                data: { window: [...recent, { time: now, requests, tokens }] },
            });
        });
        if (retryAt) throw new EmbeddingDeferred("pacing", retryAt);
    },
    async cooldown(until) {
        await prisma.$executeRaw`
            UPDATE "EmbeddingBudget" SET "blockedUntil" = GREATEST("blockedUntil", ${until}::timestamp)
            WHERE id = ${embeddingModel}
        `;
    },
});
