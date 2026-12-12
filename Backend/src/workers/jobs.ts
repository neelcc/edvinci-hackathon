import { EventJob, JobStatus } from "../generated/prisma/client.js";
import emailService from "../services/email.services.js";
import { prisma } from "../config/database.js";
import { logger } from "../utils/logger.js";
import { scheduleRetry } from "./retry.js";
import { isRetryableError } from "../utils/resend-error.js";
import { incrementJobAttempts, markJobCancelled, markJobExpired, markJobFailed } from "./queue.js";
import { env } from "../config/env.js";

export class ProcessJobs {

    constructor() {
    }
    async processEmailVerificationJob(job: EventJob) {


        if (job.attempts >= env.EMAIL_MAX_ATTEMPTS) {
            console.log(`Job ${job.id} has exceeded the maximum number of attempts (${env.EMAIL_MAX_ATTEMPTS}). Marking as failed.`);
            await markJobFailed(job);
            return;
        }

        if (!job.verificationUrl || !job.verificationUrlExpiresAt) {
            await markJobFailed(job);
            return;
        }

        if (job.verificationUrlExpiresAt && job.verificationUrlExpiresAt <= new Date()) {
            await markJobExpired(job);
            return;
        }

        const user = await prisma.user.findUnique({
            where: {
                id: job.userId,
            },
            select: {
                email: true,
                emailVerified: true,
            },
        });

        if (
            !user ||
            user.emailVerified ||
            user.email !== job.recipientEmail
        ) {
            await markJobCancelled(job);
            return;
        }

        const emailParams = {
            to: job.recipientEmail,
            subject: job.subject,
            url: job.verificationUrl,
            userId: job.userId,
        }

        logger.info(`Sending email verification for job ${job.id} to ${job.recipientEmail}`);

        const updatedJob = await incrementJobAttempts(job);

        const emailResponse = await emailService.sendEmailVerification(emailParams, job.id);

        console.log(`Email service responded with ${JSON.stringify(emailResponse, null, 2)}`);


        if (emailResponse.error) {
            if (isRetryableError(emailResponse.error)) {
                await scheduleRetry(updatedJob);
            } else {
                await markJobFailed(updatedJob);
            }

            return;
        }

        await prisma.eventJob.update({
            where: {
                id: job.id,
                claimToken: job.claimToken,
            },
            data: {
                status: JobStatus.ACCEPTED,
                updatedAt: new Date(),
                providerEmailId: emailResponse?.data.id ?? null,
                lockedUntil: null,
                claimToken: null,
                lastError: null,
            }
        })
    }

}

const processJobs = new ProcessJobs();

export default processJobs;

