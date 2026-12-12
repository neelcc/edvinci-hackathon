import { EmailDeliveryStatus, JobStatus } from "../generated/prisma/enums.js";

export type EmailVerificationParams = {
    to: string;
    subject: string;
    url: string;
    userId: string;
};

export type EmailVerificationResendParams = {
    to: string;
    subject: string;
    url: string;
};

export type UpdatedEventJobForRetry = {
    id: string;
    claimToken: string;
    status: JobStatus;
    attempts: number;
};

export const deliveryStatusMap: Record<string, EmailDeliveryStatus> = {
    "email.sent": EmailDeliveryStatus.SENT,
    "email.delivered": EmailDeliveryStatus.DELIVERED,
    "email.delivery_delayed": EmailDeliveryStatus.DELAYED,
    "email.bounced": EmailDeliveryStatus.BOUNCED,
    "email.failed": EmailDeliveryStatus.FAILED,
    "email.complained": EmailDeliveryStatus.COMPLAINED,
    "email.suppressed": EmailDeliveryStatus.SUPPRESSED,
};

export type EmailWebhook = {
    type: string;
    created_at: string;
    data: unknown;
};

export type EmailWebhookData = {
    email_id: string;
    created_at: string;
    from: string;
    to: string[];
    message_id: string;
    subject: string;
    template_id: string;
};
