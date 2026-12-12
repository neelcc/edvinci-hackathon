import { logger } from "../utils/logger.js";
import { sleep } from "../utils/sleep.js";
import { claimJobs, processJob } from "./queue.js";

export async function startWorker() {
    logger.info("Worker started");
    while (true) {
        try {
            logger.info("Worker iteration started");
            const jobs = await claimJobs();

            const results = await Promise.allSettled(jobs.map((job) => processJob(job)));

            results.forEach((result, index) => {
                if (result.status === "rejected") {
                    logger.error("Job processing failed", {
                        jobId: jobs[index].id,
                        error: result.reason,
                    });
                }
            });
        } catch (error) {
            logger.error("Worker iteration failed", error);
        }

        await sleep(10000);
    }
}
