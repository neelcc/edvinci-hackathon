import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import createHttpError from "http-errors";
import { z } from "zod";
import type { Logger } from "winston";
import { env } from "../config/env.js";
import { maxFileBytes } from "./drive.js";

const taskSchema = z.object({
    task_id: z.string(),
    task_status: z.enum(["pending", "started", "failure", "success", "partial_success", "skipped"]),
});
const resultSchema = z.object({
    chunks: z.array(
        z.object({
            chunk_index: z.number().int().nonnegative(),
            text: z.string(),
            raw_text: z.string(),
            headings: z.array(z.string()).nullish(),
            captions: z.array(z.string()).nullish(),
            doc_items: z.array(z.string()),
            page_numbers: z.array(z.number()),
        }),
    ),
    documents: z
        .array(
            z.object({
                status: z.literal("success"),
                content: z.object({ json_content: z.record(z.string(), z.unknown()) }),
            }),
        )
        .length(1),
});

export type DocumentChunk = {
    chunkIndex: number;
    rawText: string;
    contextualizedText: string;
    headings: string[];
    captions: string[];
    pageNumbers: number[];
    sourceItems: {
        reference: string;
        label?: string;
        provenance?: unknown[];
        content?: unknown;
    }[];
};

function resolveItem(document: Record<string, unknown>, reference: string) {
    const pointer = /^#\/([a-z_]+)\/(\d+)$/.exec(reference);
    if (!pointer) return { reference };
    const items = document[pointer[1]];
    const item: unknown = Array.isArray(items) ? items[Number(pointer[2])] : undefined;
    if (!item || typeof item !== "object") return { reference };
    const value = item as Record<string, unknown>;
    const label = typeof value.label === "string" ? value.label : undefined;
    return {
        reference,
        label,
        provenance: Array.isArray(value.prov) ? value.prov : undefined,
        content:
            pointer[1] === "tables"
                ? value.data
                : label === "formula"
                  ? value.orig || value.text
                  : undefined,
    };
}

async function doclingRequest(path: string, signal: AbortSignal, options: RequestInit = {}) {
    try {
        const response = await fetch(new URL(path, env.DOCLING_URL), { ...options, signal });
        if (!response.ok) {
            await response.body?.cancel();
            throw createHttpError(
                response.status >= 500 ? 502 : 422,
                "Docling rejected the document or task.",
            );
        }
        return await response.json();
    } catch (error) {
        if (createHttpError.isHttpError(error)) throw error;
        throw createHttpError(502, "Docling request failed or timed out.");
    }
}

export async function chunkDocument(
    source: Readable,
    format: string,
    extension: string,
    signal: AbortSignal,
    log?: Logger,
): Promise<DocumentChunk[]> {
    const boundary = randomUUID();
    const fields = {
        include_converted_doc: "true",
        chunking_include_raw_text: "true",
        chunking_use_markdown_tables: "true",
        convert_from_formats: format,
        convert_document_timeout: "300",
        convert_do_pdf_heading_hierarchy: "true",
        convert_include_images: "false",
    };
    let tooLarge = false;
    async function* multipart() {
        for (const [name, value] of Object.entries(fields)) {
            yield Buffer.from(
                "--" +
                    boundary +
                    '\r\nContent-Disposition: form-data; name="' +
                    name +
                    '"\r\n\r\n' +
                    value +
                    "\r\n",
            );
        }
        yield Buffer.from(
            "--" +
                boundary +
                '\r\nContent-Disposition: form-data; name="files"; filename="document.' +
                extension +
                '"\r\nContent-Type: application/octet-stream\r\n\r\n',
        );
        let bytes = 0;
        for await (const block of source as AsyncIterable<Buffer>) {
            bytes += block.length;
            if (bytes > maxFileBytes) {
                tooLarge = true;
                throw new Error("File size limit exceeded");
            }
            yield block;
        }
        yield Buffer.from("\r\n--" + boundary + "--\r\n");
    }

    const body = Readable.from(multipart());
    const init: RequestInit & { duplex: "half" } = {
        method: "POST",
        headers: { "content-type": "multipart/form-data; boundary=" + boundary },
        body: Readable.toWeb(body) as ReadableStream,
        duplex: "half",
    };
    let task;
    try {
        task = taskSchema.parse(await doclingRequest("/v1/chunk/hybrid/file/async", signal, init));
    } catch (error) {
        if (tooLarge) throw createHttpError(413, "Drive files must be 25 MiB or smaller.");
        throw error;
    } finally {
        body.destroy();
        source.destroy();
    }
    log?.info("Docling task submitted", { taskId: task.task_id });
    const id = encodeURIComponent(task.task_id);
    while (task.task_status === "pending" || task.task_status === "started") {
        await delay(1500, undefined, { signal });
        task = taskSchema.parse(await doclingRequest("/v1/status/poll/" + id, signal));
    }
    if (task.task_status !== "success") {
        throw createHttpError(
            422,
            "Docling conversion ended with status " + task.task_status + ".",
        );
    }

    const result = resultSchema.safeParse(await doclingRequest("/v1/result/" + id, signal));
    if (!result.success) throw createHttpError(502, "Docling returned an unexpected chunk result.");
    const document = result.data.documents[0].content.json_content;
    const chunks = result.data.chunks.filter((chunk) => chunk.text.trim() || chunk.raw_text.trim());
    if (!chunks.length)
        throw createHttpError(422, "Docling found no indexable text in this document.");
    if (new Set(chunks.map((chunk) => chunk.chunk_index)).size !== chunks.length) {
        throw createHttpError(502, "Docling returned duplicate chunk indexes.");
    }
    log?.info("Docling task completed", { taskId: task.task_id, chunkCount: chunks.length });
    return chunks.map((chunk) => ({
        chunkIndex: chunk.chunk_index,
        rawText: chunk.raw_text,
        contextualizedText: chunk.text.trim() ? chunk.text : chunk.raw_text,
        headings: chunk.headings ?? [],
        captions: chunk.captions ?? [],
        pageNumbers: chunk.page_numbers,
        sourceItems: chunk.doc_items.map((ref) => resolveItem(document, ref)),
    }));
}
