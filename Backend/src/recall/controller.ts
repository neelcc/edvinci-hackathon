import { randomUUID } from "node:crypto";
import type { RequestHandler } from "express";
import error from "http-errors";
import { z } from "zod";
import { logger } from "../utils/logger.js";
import { RecallService, publicSession } from "./service.js";
const create = z.strictObject({ clientId: z.uuid(), sectionId: z.string().trim().min(1).max(500) });
export class RecallController {
    constructor(private service: RecallService) {}
    handle(action: "create" | "list" | "get" | "finish"): RequestHandler {
        return async (req, res) => {
            const requestId = (res.locals.requestId = randomUUID());
            const started = performance.now();
            res.set("Cache-Control", "no-store").set("X-Request-Id", requestId);
            const log = logger.child({ module: "recall", requestId, action });
            try {
                const documentId = z.uuid().parse(req.params.documentId);
                const owner = { userId: req.user!.id, documentId };
                if (action === "list") {
                    res.json(await this.service.list(owner));
                    return;
                }
                if (action === "create") {
                    const { clientId, sectionId } = create.parse(req.body);
                    res.status(201).json(
                        publicSession(await this.service.create(owner, clientId, sectionId)),
                    );
                    return;
                }
                const id = z.uuid().parse(req.params.id);
                if (action === "finish") z.strictObject({}).optional().parse(req.body);
                res.json(
                    publicSession(
                        action === "get"
                            ? await this.service.find(owner, id)
                            : await this.service.finish(owner, id),
                    ),
                );
            } catch (e) {
                const status =
                    e instanceof z.ZodError ? 400 : error.isHttpError(e) ? e.status : 500;
                log.error("Recall request failed", { status });
                res.status(status).json({
                    errors: [
                        {
                            ref: requestId,
                            msg: error.isHttpError(e)
                                ? e.message
                                : status === 400
                                  ? "Invalid Recall request."
                                  : "Recall request failed.",
                        },
                    ],
                });
            } finally {
                log.info("Recall request ended", { durationMs: performance.now() - started });
            }
        };
    }
}
