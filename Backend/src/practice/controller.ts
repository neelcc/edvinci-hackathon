import type { RequestHandler } from "express";
import { z } from "zod";
import error from "http-errors";
import { randomUUID } from "node:crypto";
import { env } from "../config/env.js";
import { logger } from "../utils/logger.js";
import { optionId } from "./generator.js";
import { sourceSchema } from "./sources.js";
import { PracticeService } from "./service.js";
import type { Owner } from "./repository.js";

const create = z.strictObject({
    source: sourceSchema,
    count: z.number().int().min(1).max(20).default(10),
});
const submit = z.strictObject({ answers: z.record(z.uuid(), optionId) });
function parse<T>(schema: z.ZodType<T>, input: unknown) {
    const result = schema.safeParse(input);
    if (!result.success) throw error(400, "Invalid Practice request.");
    return result.data;
}

export class PracticeController {
    constructor(private service = new PracticeService()) {}
    private handle(
        action: string,
        run: (owner: Owner, id: string, body: unknown, signal: AbortSignal) => Promise<unknown>,
        status = 200,
    ): RequestHandler {
        return async (req, res) => {
            const started = performance.now();
            const requestId = (res.locals.requestId = randomUUID());
            res.set("Cache-Control", "no-store").set("X-Request-Id", requestId);
            const signal = AbortSignal.timeout(env.PRACTICE_TIMEOUT_MS);
            try {
                const owner = {
                    userId: req.user!.id,
                    documentId: parse(z.uuid(), req.params.documentId),
                };
                const id = req.params.id === undefined ? "" : parse(z.uuid(), req.params.id);
                res.status(status).json(await run(owner, id, req.body, signal));
            } catch (e) {
                const failure = signal.aborted
                    ? error(504, "Practice timed out. Try fewer questions.")
                    : e;
                logger.error("Practice request failed", {
                    action,
                    requestId,
                    status: error.isHttpError(failure) ? failure.status : 500,
                });
                throw failure;
            } finally {
                logger.info("Practice request ended", {
                    action,
                    requestId,
                    durationMs: performance.now() - started,
                });
            }
        };
    }
    sections = this.handle("sections", (o, _id, _body, s) => this.service.sections(o, s));
    create = this.handle(
        "create",
        (o, _id, body, s) => {
            const { source, count } = parse(create, body);
            return this.service.generate(o, source, count, s);
        },
        201,
    );
    list = this.handle("list", (o) => this.service.list(o));
    get = this.handle("get", (o, id) => this.service.get(o, id));
    submit = this.handle("submit", (o, id, body) =>
        this.service.submit(o, id, parse(submit, body).answers),
    );
    results = this.handle("results", (o, id) => this.service.results(o, id));
    retest = this.handle("retest", (o, id, _body, s) => this.service.retest(o, id, s), 201);
}
