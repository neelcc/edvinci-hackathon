import { prisma } from "../config/database.js";
import { deliveryStatusMap, EmailWebhook, EmailWebhookData } from "../types/index.js";

class EmailEventService {
    async processEmailEvent(webhookEventId: string, event: EmailWebhook) {
        const deliveryStatus = deliveryStatusMap[event.type];

        if (!deliveryStatus) return;

        const data = event.data as EmailWebhookData;

        const providerEmailId = data.email_id;
        const occurredAt = new Date(data.created_at);

        console.log(
            `Processing email event ${event.type} for providerEmailId: ${providerEmailId}, occurredAt: ${occurredAt.toISOString()}`,
        );

        if (!providerEmailId || Number.isNaN(occurredAt.getTime())) {
            throw new Error("Invalid email event payload");
        }

        await prisma.$transaction(async (tx) => {
            const job = await tx.eventJob.findUnique({
                where: {
                    providerEmailId,
                },
            });

            const result = await tx.emailEvent.createMany({
                data: [
                    {
                        emailJobId: job?.id ?? null,
                        webhookEventId,
                        providerEmailId,
                        eventType: event.type,
                        occurredAt,
                    },
                ],
                skipDuplicates: true,
            });

            // Duplicate webhook
            if (result.count === 0) return;

            // Webhook arrived before worker saved providerEmailId
            if (!job) return;

            await tx.eventJob.updateMany({
                where: {
                    id: job.id,
                    OR: [
                        {
                            deliveryStatusUpdatedAt: null,
                        },
                        {
                            deliveryStatusUpdatedAt: {
                                lt: occurredAt,
                            },
                        },
                    ],
                },
                data: {
                    deliveryStatus,
                    deliveryStatusUpdatedAt: occurredAt,
                },
            });
        });
    }
}

export const emailEventService = new EmailEventService();
