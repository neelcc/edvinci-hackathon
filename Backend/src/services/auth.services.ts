import { EmailVerificationParams } from "../types/index.js";
import { env } from "../config/env.js";
import { prisma } from "../config/database.js";
import { EventAction } from "../generated/prisma/browser.js";
import { randomUUID } from "node:crypto";

class AuthService {

    constructor() {
    }

    async sendVerificationEmail({ to, subject, url, userId }: EmailVerificationParams) {

            const jobId = randomUUID();

            await prisma.eventJob.create({
                data: {
                    id : jobId,
                    action: EventAction.EMAIL_VERIFICATION,
                    userId: userId,
                    subject: subject,
                    recipientEmail: to,
                    verificationUrl: url,
                    verificationUrlExpiresAt: new Date(Date.now() +  60 * 60 * 1000),
                    idempotencyKey: `email_verification/${jobId}`,
                }
            })

            return jobId;
    }


}

const authService = new AuthService();



export default authService;