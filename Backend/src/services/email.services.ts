import { Resend } from "resend";
import { EmailVerificationResendParams } from "../types/index.js";
import { env } from "../config/env.js";

class EmailService {
    private resend: Resend;

    constructor() {
        this.resend = new Resend(env.RESEND_API_KEY);
    }

    async sendEmailVerification(
        { to, subject, url }: EmailVerificationResendParams,
        jobId: string,
    ) {
        return await this.resend.emails.send(
            {
                to: to,
                subject: subject,
                template: {
                    id: env.RESEND_EMAIL_VERIFICATION_TEMPLATE_ID,
                    variables: {
                        verifyUrl: url,
                    },
                },
            },
            {
                idempotencyKey: `email_verification/${jobId}`,
            },
        );
    }
}

const emailService = new EmailService();

export default emailService;
