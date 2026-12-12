import { randomUUID } from "node:crypto";
import express, { type RequestHandler } from "express";
import createHttpError from "http-errors";
import { z } from "zod";
import { requireAuth } from "../middleware/require-auth.js";
import { LearnController } from "./learn.controller.js";

const router = express.Router();
const controller = new LearnController();
const documentParams = z.object({ documentId: z.uuid() });
const conversationParams = documentParams.extend({ conversationId: z.uuid() });
const root = "/:documentId/conversations";
const messages = root + "/:conversationId/messages";

function validate(schema: z.ZodType): RequestHandler {
    return (req, res, next) => {
        const result = schema.safeParse({ params: req.params, body: req.body });
        if (!result.success) throw createHttpError(400, "Invalid Learn Mode request.");
        res.locals.input = result.data;
        next();
    };
}

router.use(
    "/:documentId/conversations",
    (req, res, next) => {
        res.locals.requestId = randomUUID();
        res.set("Cache-Control", "no-store").set("X-Request-Id", res.locals.requestId);
        next();
    },
    requireAuth,
);
router.get(root, validate(z.object({ params: documentParams })), controller.list.bind(controller));
router.post(
    root,
    validate(
        z.object({
            params: documentParams,
            body: z
                .object({ title: z.string().trim().min(1).max(100).default("New conversation") })
                .default({ title: "New conversation" }),
        }),
    ),
    controller.create.bind(controller),
);
router.get(
    messages,
    validate(z.object({ params: conversationParams })),
    controller.history.bind(controller),
);
router.post(
    messages,
    validate(
        z.object({
            params: conversationParams,
            body: z.object({
                clientMessageId: z.uuid(),
                question: z.string().trim().min(1).max(1000),
            }),
        }),
    ),
    controller.send.bind(controller),
);

export default router;
