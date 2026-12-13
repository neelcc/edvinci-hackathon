import { randomUUID } from "node:crypto";
import { it, expect, vi } from "vitest";
import { readingOrder, sectionPath } from "../documents/docling.js";
import { resolveSection } from "../practice/sources.js";
import { PracticeGenerator } from "../practice/generator.js";
import { InvalidModelOutput, OllamaIntegration } from "../integrations/ollama.js";

it("keeps only verified common Docling ancestry", () => {
    const item = (ref: string, text?: string) => ({
        parent: { $ref: ref },
        label: text ? "section_header" : "text",
        text,
    });
    const doc = {
        texts: [
            item("#/body", "Book"),
            item("#/texts/0", "Chapter 2"),
            item("#/texts/1"),
            item("#/texts/0", "Chapter 3"),
        ],
    };
    expect(sectionPath(doc, ["#/texts/2"]).map((s) => s.title)).toEqual(["Book", "Chapter 2"]);
    expect(sectionPath(doc, ["#/texts/2", "#/texts/3"]).map((s) => s.title)).toEqual(["Book"]);
    expect(sectionPath(doc, ["#/texts/8"])).toEqual([]);
});
it("distinguishes chapter numbers and ambiguous titles", () => {
    const sections = ["Chapter 20", "Chapter 2.1", "Chapter 2: Light", "Chapter 2: Sound"].map(
        (title, i) => ({
            id: String(i),
            title,
            path: [title],
            firstChunk: i,
            lastChunk: i,
            pageNumbers: [],
        }),
    );
    expect(() => resolveSection("Test me on Chapter 2", sections.slice(0, 2))).toThrow(/not found/);
    expect(() => resolveSection("Test me on Chapter 2", sections)).toThrow(/Ambiguous/);
    expect(resolveSection("Test me on Chapter 2", sections.slice(0, 3)).id).toBe("2");
    expect(resolveSection("Sound", sections).id).toBe("3");
});
const quote = "The indicator turns red when the battery is low.";
const chunkId = randomUUID();
const evidence = {
    chunkId,
    evidenceId: chunkId,
    excerpt: quote,
    rawText: quote,
    contextualizedText: quote,
    score: 1,
    headings: [],
    sourceItems: [],
    pageNumbers: [],
    userId: "a",
    revision: randomUUID(),
    documentId: randomUUID(),
};
const draft = {
    question: "Which color means low charge?",
    options: ["red", "green", "blue", "black"],
    concept: "charge",
    correct: "A",
    difficulty: "easy",
    source: 0,
    explanation: quote,
    quote,
};
it.each(["quote", "ambiguous", "unsupported", "duplicate", "malformed", "wrong key"])(
    "rejects %s output",
    async (kind) => {
        const model = new OllamaIntegration();
        vi.spyOn(model, "structured").mockImplementation(async (stage) => {
            if (kind === "malformed") throw new InvalidModelOutput();
            if (stage === "practice-review")
                return {
                    checks: [
                        {
                            item: 0,
                            options:
                                kind === "wrong key"
                                    ? { A: "WRONG", B: "CORRECT", C: "WRONG", D: "WRONG" }
                                    : { A: "CORRECT", B: "WRONG", C: "WRONG", D: "WRONG" },
                            duplicateOf: "NONE",
                            grounding:
                                kind === "unsupported" ? "UNSUPPORTED_EXPLANATION" : "SUPPORTED",
                        },
                    ],
                };
            return {
                items: [
                    {
                        ...draft,
                        ...(kind === "quote"
                            ? { quote: "The charge is full." }
                            : kind === "ambiguous"
                              ? { options: ["Red", "red", "blue", "black"] }
                              : {}),
                    },
                ],
            };
        });
        const generator = new PracticeGenerator(model);
        await expect(
            generator.generate([evidence], kind === "duplicate" ? 2 : 1, AbortSignal.timeout(5000)),
        ).rejects.toMatchObject({ status: kind === "malformed" ? 502 : 422 });
    },
);
it("resolves repeated flat headings by reading order and checks chunk headings", () => {
    const header = { label: "section_header", text: "Summary", level: 1 };
    const text = { label: "text", parent: { $ref: "#/body" } };
    const doc = {
        body: { children: [0, 1, 2, 3].map((i) => ({ $ref: "#/texts/" + i })) },
        texts: [header, text, header, text],
    };
    const order = readingOrder(doc);
    expect(sectionPath(doc, ["#/texts/3"], order, ["Summary"])[0].reference).toBe("#/texts/2");
    expect(sectionPath(doc, ["#/texts/1", "#/texts/3"], order, ["Summary"])).toEqual([]);
    expect(sectionPath(doc, ["#/texts/3"], order, ["Anything else"])).toEqual([]);
});
