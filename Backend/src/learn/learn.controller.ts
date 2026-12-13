import type { Request, Response } from "express";
import createHttpError from "http-errors";
import { logger } from "../utils/logger.js";
import { LearnService } from "./learn.service.js";

export class LearnController {
    constructor(private readonly service = new LearnService()) {}

    async create(req: Request, res: Response) {
        const { params, body } = res.locals.input;
        res.status(201).json(
            await this.service.create(
                req.user!.id,
                params.documentId,
                body.title,
                res.locals.requestId,
            ),
        );
    }

    async list(req: Request, res: Response) {
        const { params } = res.locals.input;
        res.json(await this.service.list(req.user!.id, params.documentId));
    }

    async history(req: Request, res: Response) {
        const { params } = res.locals.input;
        res.json(
            await this.service.history(req.user!.id, params.documentId, params.conversationId),
        );
    }

    async send(req: Request, res: Response) {
        const { params, body } = res.locals.input;
        const stream = req.get("accept")?.includes("application/x-ndjson");
        const abort = new AbortController();
        const cancel = () => abort.abort();
        res.once("close", cancel);
        const emit = (event: string, data: unknown) => {
            if (!stream || res.destroyed) return;
            if (!res.headersSent) res.set("X-Accel-Buffering", "no").type("application/x-ndjson");
            res.write(JSON.stringify({ event, data }) + "\n");
        };
        try {
            const result = await this.service.send(
                req.user!.id,
                params.documentId,
                params.conversationId,
                body.clientMessageId,
                body.question,
                res.locals.requestId,
                abort.signal,
                emit,
            );
            if (!stream) {
                res.status(result.replayed ? 200 : 201).json(result);
                return;
            }
            emit("citations", { citations: result.messages[1]?.citations ?? [] });
            emit("final", result);
            res.end();
            logger.info("Learn stream completed", { requestId: res.locals.requestId });
        } catch (error) {
            if (res.destroyed) return;
            if (!res.headersSent) throw error;
            const expected = createHttpError.isHttpError(error);
            emit("error", {
                status: expected ? error.status : 500,
                message: expected ? error.message : "Learn request failed.",
                retryAfter: expected ? error.headers?.["Retry-After"] : undefined,
            });
            res.end();
        } finally {
            res.off("close", cancel);
        }
    }
}
