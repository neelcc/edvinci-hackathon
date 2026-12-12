import { afterEach, beforeEach, expect, it, vi } from "vitest";

const settings = vi.hoisted(() => ({
    GOOGLE_API_KEY: "test-key",
    GEMINI_EMBED_BATCH_SIZE: 4,
    GEMINI_EMBED_RPM: 12,
    GEMINI_EMBED_TPM: 12000,
}));
vi.mock("../config/env.js", () => ({ env: settings }));

const start = Date.UTC(2026, 11, 12, 12);
let clock = start;

beforeEach(() => {
    vi.resetModules();
    clock = start;
    settings.GEMINI_EMBED_BATCH_SIZE = 4;
    settings.GEMINI_EMBED_RPM = 12;
    settings.GEMINI_EMBED_TPM = 12000;
    vi.spyOn(Date, "now").mockImplementation(() => clock);
});

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

const vectors = () => Response.json({ embeddings: [{ values: Array(3072).fill(0.1) }] });

it("coordinates concurrent callers and counts requests in a rolling minute", async () => {
    settings.GEMINI_EMBED_RPM = 1;
    const api = vi.fn(async () => vectors());
    vi.stubGlobal("fetch", api);
    const { GeminiEmbeddings } = await import("../documents/gemini.js");
    const first = new GeminiEmbeddings();
    const second = new GeminiEmbeddings();
    const running = first.embedDocuments(["One"]);
    await expect(second.embedDocuments(["Two"])).rejects.toMatchObject({
        kind: "pacing",
        retryAt: new Date(start + 2000),
    });
    await running;
    await expect(second.embedDocuments(["Two"])).rejects.toMatchObject({
        kind: "pacing",
        retryAt: new Date(start + 60000),
    });
    expect(api).toHaveBeenCalledTimes(1);
    clock += 60000;
    await expect(second.embedDocuments(["Two"])).resolves.toHaveLength(1);
    expect(api).toHaveBeenCalledTimes(2);
});

it("accounts for multibyte input and reduces batch size against the token budget", async () => {
    settings.GEMINI_EMBED_TPM = 8;
    const api = vi.fn(async () => vectors());
    vi.stubGlobal("fetch", api);
    const { embeddingBatch, GeminiEmbeddings } = await import("../documents/gemini.js");
    const sprout = String.fromCodePoint(0x1f331);
    expect(embeddingBatch([sprout, sprout.repeat(2), "a"])).toEqual([sprout]);
    const embedder = new GeminiEmbeddings();
    await embedder.embedDocuments([sprout]);
    clock += 30000;
    await expect(embedder.embedDocuments([sprout.repeat(2)])).rejects.toMatchObject({
        kind: "pacing",
        retryAt: new Date(start + 60000),
    });
    expect(api).toHaveBeenCalledTimes(1);
});

it("backs off on a bare 429 without retrying inside the Gemini adapter", async () => {
    const api = vi.fn(async () => Response.json({}, { status: 429 }));
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    vi.stubGlobal("fetch", api);
    const { GeminiEmbeddings } = await import("../documents/gemini.js");
    await expect(
        new GeminiEmbeddings().embedDocuments(["One"], undefined, 2),
    ).rejects.toMatchObject({
        kind: "throttled",
        retryAt: new Date(start + 90000),
    });
    expect(api).toHaveBeenCalledTimes(1);
});
