import { Router, raw } from "express";
import { WebhookController } from "../controller.ts/webhook.controller.js";
import { asyncWrapper } from "../utils/wrapper.js";

const router = Router();
const webhookController = new WebhookController();
    

router.post(
    "/resend",
    raw({ type: "application/json" }),
    asyncWrapper(webhookController.handleResendWebhook)
);

export default router;