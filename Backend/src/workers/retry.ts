import { prisma } from "../config/database.js";
import { env } from "../config/env.js";
import { EventJob } from "../generated/prisma/client.js";
import { JobStatus } from "../generated/prisma/enums.js";
import { calculateDelay } from "../utils/index.js";
import { markJobFailed } from "./queue.js";

export async function scheduleRetry(job: EventJob) {

     if (job.attempts >= env.EMAIL_MAX_ATTEMPTS) {
        await markJobFailed(job);
                return;
        }
    
    const delay = calculateDelay(job.attempts);

         await prisma.eventJob.update({
        where: {
            id: job.id,
            claimToken: job.claimToken,
            status: JobStatus.PROCESSING,
        },
        data: {
            status: JobStatus.RETRY_SCHEDULED,
            nextAttemptAt: new Date(Date.now() + delay),
            lockedUntil: null,
            claimToken: null,
        },
        select: {
            id: true,
            attempts: true,
        }
    })

}



