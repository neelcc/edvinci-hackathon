import "dotenv/config";
import { z } from "zod";

const envSchema = z.object({
    NODE_ENV: z.enum(["development", "production", "test"]).default("development"),

    PORT: z.coerce.number().int().positive().default(3000),

    CORS_ORIGIN: z.string(),

    DATABASE_URL: z.string().min(1),

    BETTER_AUTH_SECRET: z.string().min(32),
    BETTER_AUTH_URL: z.url(),

    RESEND_API_KEY: z.string().min(1),
    RESEND_FROM_EMAIL: z.string().email(),
    RESEND_EMAIL_VERIFICATION_TEMPLATE_ID: z.string().min(1),
    EMAIL_MAX_ATTEMPTS: z.coerce.number().int().positive(),
    RESEND_WEBHOOK_SECRET: z.string().min(1),

    BASE_DELAY_MS: z.coerce.number().int().positive(),
    MAX_DELAY_MS: z.coerce.number().int().positive(),

    CLIENT_URL: z.url(),

    GOOGLE_CLIENT_ID: z.string().min(1),
    GOOGLE_CLIENT_SECRET: z.string().min(1),

    GOOGLE_DRIVE_CLIENT_ID: z.string().min(1),
    GOOGLE_DRIVE_CLIENT_SECRET: z.string().min(1),
    GOOGLE_DRIVE_REDIRECT_URI: z.string().url(),

    GOOGLE_PICKER_API_KEY: z.string().min(1).optional(),
    GOOGLE_PICKER_APP_ID: z.string().regex(/^\d+$/).optional(),
    GOOGLE_API_KEY: z.string().min(1).optional(),
    GEMINI_LIVE_MODEL: z.string().min(1).default("gemini-3.1-flash-live-preview"),
    GEMINI_EMBED_BATCH_SIZE: z.coerce.number().int().min(1).max(16).default(4),
    GEMINI_EMBED_RPM: z.coerce.number().int().positive().default(12),
    GEMINI_EMBED_TPM: z.coerce.number().int().positive().default(12000),
    LEARN_CANDIDATE_LIMIT: z.coerce.number().int().min(1).max(30).default(10),
    LEARN_CONTEXT_LIMIT: z.coerce.number().int().min(1).max(8).default(5),
    DOCLING_URL: z.url().default("http://127.0.0.1:5001"),
    QDRANT_URL: z.url().default("http://127.0.0.1:6333"),
    QDRANT_API_KEY: z.string().min(1).optional(),
    PRACTICE_THRESHOLD: z.coerce.number().int().min(1).max(100).default(70),
    PRACTICE_TIMEOUT_MS: z.coerce.number().int().min(1000).max(1800000).default(300000),
    OLLAMA_MODEL: z.string().min(1).default("qwen2.5-coder:7b"),
    OLLAMA_BASE_URL: z.string().url().default("http://localhost:11434"),

    LOG_LEVEL: z.enum(["error", "warn", "info", "http", "debug"]).default("info"),
});

const result = envSchema.safeParse(process.env);

if (!result.success) {
    console.error("Invalid environment configuration:", z.treeifyError(result.error));

    process.exit(1);
}

export const env = result.data;
