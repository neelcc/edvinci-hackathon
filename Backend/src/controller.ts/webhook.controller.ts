import { Request, Response } from "express";
import { resend } from "../config/resend.js";
import { env } from "../config/env.js";
import { logger } from "../utils/logger.js";
import { WebhookEventPayload } from "resend";
import { emailEventService } from "../services/webhook.services.js";

export class WebhookController {
    constructor() {}

    async handleResendWebhook(req: Request, res: Response) {
        const webhookId = req.get("svix-id");
        const timestamp = req.get("svix-timestamp");
        const signature = req.get("svix-signature");

        if (!webhookId || !timestamp || !signature) {
            return res.status(400).json({
                message: "Missing webhook headers",
            });
        }

        console.log(
            `Received webhook with ID: ${webhookId}, Timestamp: ${timestamp}, Signature: ${signature}`,
        );

        let event: WebhookEventPayload;

        try {
            event = resend.webhooks.verify({
                payload: req.body.toString("utf8"),
                headers: {
                    id: webhookId,
                    timestamp,
                    signature,
                },
                webhookSecret: env.RESEND_WEBHOOK_SECRET,
            });
            console.log("Webhook verified successfully:", event);
        } catch {
            logger.warn("Invalid Resend webhook signature");

            return res.status(400).json({
                message: "Invalid webhook signature",
            });
        }

        try {
            console.log("Received webhook event:", event);
            console.log("Processing webhook event with ID:", webhookId);
            await emailEventService.processEmailEvent(webhookId, event);
            console.log("Webhook event processed successfully with ID:", webhookId);

            return res.status(200).json({
                received: true,
            });
        } catch (error) {
            logger.error("Webhook processing failed", error);

            return res.status(500).json({
                message: "Webhook processing failed",
            });
        }
    }
}
