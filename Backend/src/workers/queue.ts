import { logger } from "better-auth";
import { prisma } from "../config/database.js";
import { EventJob, JobStatus } from "../generated/prisma/client.js";
import processJobs from "./jobs.js";

export async function claimJobs(): Promise<EventJob[]> {
    
  const claimToken = crypto.randomUUID();

  const jobs = await prisma.$queryRaw<EventJob[]>`
    WITH eligible_jobs AS (
      SELECT id
      FROM "EventJob"
      WHERE
        (
          status IN ('PENDING', 'RETRY_SCHEDULED')
          AND "nextAttemptAt" <= NOW()
        )
        OR
        (
          status = 'PROCESSING'
          AND "lockedUntil" <= NOW()
        )
      ORDER BY "nextAttemptAt" ASC, id ASC
      LIMIT 10
      FOR UPDATE SKIP LOCKED
    )
    UPDATE "EventJob" AS job
    SET
      status = 'PROCESSING',
      "claimToken" = ${claimToken},
      "lockedUntil" = NOW() + INTERVAL '60 seconds',
      "updatedAt" = NOW()
    FROM eligible_jobs
    WHERE job.id = eligible_jobs.id
    RETURNING job.*;
  `;

  logger.info(`Claimed ${jobs.length} jobs`);

  return jobs;

}
   
export async function processJob(job: EventJob) {
 logger.info(`Processing job ${job.id}`);
        switch (job.action) {
            case "EMAIL_VERIFICATION":
                await processJobs.processEmailVerificationJob(job);
                break;
        }
}

export async function incrementJobAttempts(job: EventJob) : Promise<EventJob> {
    return await prisma.eventJob.update({
        where: {
            id: job.id,
            claimToken: job.claimToken,
            status: JobStatus.PROCESSING,
        },
        data: {
            attempts: {
                increment: 1,
            },
        }
    });
}

async function finalizeJob(job: EventJob, status: JobStatus, reason?: string) {
    const result = await prisma.eventJob.updateMany({
        where: {
            id: job.id,
            claimToken: job.claimToken,
            status: JobStatus.PROCESSING,
        },
        data: {
            status: status,
            updatedAt: new Date(),
            lockedUntil: null,
            claimToken: null,
            lastError: reason ?? null,
        },
    });

      if (result.count === 0) {
    logger.warn(`Job ${job.id} claim was lost`);
  }
 
}

export async function markJobFailed(job: EventJob) {
    finalizeJob(job, JobStatus.FAILED, "Job failed");
    return;
}

export async function markJobExpired(job: EventJob) {
   finalizeJob(job, JobStatus.EXPIRED, "Verification URL has expired");
    return;
}

export async function markJobCancelled(job: EventJob) {
   finalizeJob(job, JobStatus.CANCELLED, "Email has been changed or user has been deleted");
    return;
}


