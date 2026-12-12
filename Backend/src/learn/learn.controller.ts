import type { Request, Response } from "express";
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
        const result = await this.service.send(
            req.user!.id,
            params.documentId,
            params.conversationId,
            body.clientMessageId,
            body.question,
            res.locals.requestId,
        );
        res.status(result.replayed ? 200 : 201).json(result);
    }
}
