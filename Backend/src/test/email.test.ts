
import {
    describe,
    it,
    expect,
    vi,
    beforeEach,
    afterEach,
} from "vitest";

import type { EventJob } from "../generated/prisma/client.js";

// ==========================================
// 1. CREATE MOCKS
// ==========================================

const mocks = vi.hoisted(() => ({
    findUnique: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
    sendEmailVerification: vi.fn(),
    markJobFailed: vi.fn(),
    markJobExpired: vi.fn(),
    markJobCancelled: vi.fn(),
    scheduleRetry: vi.fn(),
    incrementJobAttempts: vi.fn(),
}));

// ==========================================
// 2. MOCK EXTERNAL DEPENDENCIES
// ==========================================

vi.mock("../config/database.js", () => ({
    prisma: {
        user: {
            findUnique: mocks.findUnique,
        },
        eventJob: {
            update: mocks.update,
            updateMany: mocks.updateMany,
        },
    },
}));

vi.mock("../config/env.js", () => ({
    env: {
        EMAIL_MAX_ATTEMPTS: 4,
    },
}));

vi.mock("../services/email.services.js", () => ({
    default: {
        sendEmailVerification: mocks.sendEmailVerification,
    },
}));

vi.mock("../workers/queue.js", () => ({
    incrementJobAttempts: mocks.incrementJobAttempts,
    markJobFailed: mocks.markJobFailed,
    markJobExpired: mocks.markJobExpired,
    markJobCancelled: mocks.markJobCancelled,
}));

vi.mock("../workers/retry.js", () => ({
    scheduleRetry: mocks.scheduleRetry,
}));

vi.mock("../utils/logger.js", () => ({
    logger: {
        info: vi.fn(),
        error: vi.fn(),
        warn: vi.fn(),
        debug: vi.fn(),
    },
}));

// Import the REAL implementation
import processJobs from "../workers/jobs.js";

// ==========================================
// 3. CREATE A TEST JOB FACTORY
// ==========================================

function createJob(
    overrides: Partial<EventJob> = {}
): EventJob {
    return {
        id: "job-101",
        action: "EMAIL_VERIFICATION",
        status: "PROCESSING",

        userId: "user-101",
        recipientEmail: "student@example.com",
        subject: "Verify your email",

        verificationUrl: "https://example.com/verify?token=test",
        verificationUrlExpiresAt: new Date(
            Date.now() + 60 * 60 * 1000
        ),

        attempts: 0,
        claimToken: "claim-101",
        lockedUntil: new Date(Date.now() + 60_000),

        nextAttemptAt: new Date(),
        providerEmailId: null,
        deliveryStatus: "UNKNOWN",

        createdAt: new Date(),
        updatedAt: new Date(),
        lastError: null,

        ...overrides,
    } as EventJob;
}

// ==========================================
// 4. TEST SUITE
// ==========================================

describe("Email Verification Worker", () => {

    beforeEach(() => {
        vi.resetAllMocks();

        vi.useFakeTimers();
        vi.setSystemTime(
            new Date("2026-12-08T08:00:00Z")
        );

        // Default: user exists and is not verified
        mocks.findUnique.mockResolvedValue({
            id: "user-101",
            email: "student@example.com",
            emailVerified: false,
        });

        // Simulate Prisma incrementing attempts
        mocks.update.mockImplementation(
            async ({ data }) =>
                createJob({
                    attempts: 1,
                    ...(
                        typeof data.status === "string"
                            ? { status: data.status }
                            : {}
                    ),
                })
        );

        mocks.updateMany.mockResolvedValue({
            count: 1,
        });

        // Default: Resend accepts the email
        mocks.sendEmailVerification.mockResolvedValue({
            data: {
                id: "resend-email-101",
            },
            error: null,
        });
        
        mocks.incrementJobAttempts.mockImplementation(
            async (job: EventJob) => ({
                ...job,
                attempts: job.attempts + 1,
            })
        );
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    // ========================================
    // TEST 1: Expired verification URL
    // ========================================

    it("should mark the job EXPIRED when the verification URL expires", async () => {

        const job = createJob({
            verificationUrlExpiresAt: new Date(
                Date.now() - 1000
            ),
        });

        await processJobs.processEmailVerificationJob(job);

        expect(mocks.markJobExpired)
            .toHaveBeenCalledWith(job);

        expect(mocks.sendEmailVerification)
            .not.toHaveBeenCalled();

        expect(mocks.scheduleRetry)
            .not.toHaveBeenCalled();
    });

    // ========================================
    // TEST 2: Retryable Resend error
    // ========================================

    it("should schedule a retry when Resend returns a retryable error", async () => {
        const job = createJob();

      

        mocks.update.mockResolvedValueOnce(job);

        mocks.incrementJobAttempts.mockResolvedValueOnce({
            ...job,
            attempts: job.attempts + 1,
        });

        mocks.sendEmailVerification.mockResolvedValue({
            data: null,
            error: {
                name: "rate_limit_exceeded",
                message: "Too many requests",
                statusCode: 429,
            },
        });

        mocks.scheduleRetry.mockResolvedValueOnce({
            id: job.id,
            attempts: 1,
        });

        await processJobs.processEmailVerificationJob(job);

        expect(mocks.sendEmailVerification)
            .toHaveBeenCalledTimes(1);

        expect(mocks.scheduleRetry)
            .toHaveBeenCalledTimes(1);

        expect(mocks.scheduleRetry)
            .toHaveBeenCalledWith(
                expect.objectContaining({
                    id: job.id,
                    attempts: 1,
                })
            );

        expect(mocks.markJobFailed)
            .not.toHaveBeenCalled();
    });

    // ========================================
    // TEST 3: User changed email address
    // ========================================

    it("should cancel the job when the user changes their email", async () => {

        const job = createJob();

        mocks.findUnique.mockResolvedValue({
            id: job.userId,
            email: "new-email@example.com",
            emailVerified: false,
        });

        await processJobs.processEmailVerificationJob(job);

        expect(mocks.markJobCancelled)
            .toHaveBeenCalledTimes(1);

        expect(mocks.sendEmailVerification)
            .not.toHaveBeenCalled();

        expect(mocks.scheduleRetry)
            .not.toHaveBeenCalled();
    });

    // ========================================
    // TEST 4: Maximum attempts exceeded
    // ========================================

    it("should mark the job FAILED when the attempt budget is exhausted", async () => {

        console.log("--------------------------------Running test for maximum attempts exceeded");
        const job = createJob({
            attempts: 4,
        });

        await processJobs.processEmailVerificationJob(job);

        expect(mocks.markJobFailed)
            .toHaveBeenCalledTimes(1);

        expect(mocks.sendEmailVerification)
            .not.toHaveBeenCalled();

        expect(mocks.scheduleRetry)
            .not.toHaveBeenCalled();
    });

    // ========================================
    // TEST 5: User already verified
    // ========================================

    it("should cancel the job when the user is already verified", async () => {

        const job = createJob();

        mocks.findUnique.mockResolvedValue({
            id: job.userId,
            email: job.recipientEmail,
            emailVerified: true,
        });

        await processJobs.processEmailVerificationJob(job);

        expect(mocks.markJobCancelled)
            .toHaveBeenCalledTimes(1);

        expect(mocks.sendEmailVerification)
            .not.toHaveBeenCalled();
    });

    // ========================================
    // TEST 6: Successful email dispatch
    // ========================================

    it("should mark the job ACCEPTED and save the provider email ID", async () => {

        const job = createJob();

        await processJobs.processEmailVerificationJob(job);

        expect(mocks.sendEmailVerification)
            .toHaveBeenCalledTimes(1);

        const updates = [
            ...mocks.update.mock.calls,
            ...mocks.updateMany.mock.calls,
        ];

        expect(updates).toEqual(
            expect.arrayContaining([
                [
                    expect.objectContaining({
                        data: expect.objectContaining({
                            status: "ACCEPTED",
                            providerEmailId: "resend-email-101",
                        }),
                    }),
                ],
            ])
        );

        expect(mocks.scheduleRetry)
            .not.toHaveBeenCalled();
    });

    // ========================================
    // TEST 7: Non-retryable Resend error
    // ========================================

    it("should fail without retrying when the API key is invalid", async () => {

        const job = createJob();

        mocks.sendEmailVerification.mockResolvedValue({
            data: null,
            error: {
                name: "invalid_api_key",
                message: "API key is invalid",
                statusCode: 401,
            },
        });

        await processJobs.processEmailVerificationJob(job);

        expect(mocks.markJobFailed)
            .toHaveBeenCalledTimes(1);

        expect(mocks.scheduleRetry)
            .not.toHaveBeenCalled();
    });
});
