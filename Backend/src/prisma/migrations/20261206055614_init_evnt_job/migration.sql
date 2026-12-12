-- CreateEnum
CREATE TYPE "EventAction" AS ENUM ('EMAIL_VERIFICATION');

-- CreateEnum
CREATE TYPE "JobStatus" AS ENUM ('PENDING', 'PROCESSING', 'RETRY_SCHEDULED', 'ACCEPTED', 'FAILED', 'CANCELLED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "EmailDeliveryStatus" AS ENUM ('UNKNOWN', 'SENT', 'DELIVERED', 'DELAYED', 'BOUNCED', 'FAILED', 'COMPLAINED', 'SUPPRESSED');

-- CreateTable
CREATE TABLE "EventJob" (
    "id" TEXT NOT NULL,
    "action" "EventAction" NOT NULL,
    "status" "JobStatus" NOT NULL DEFAULT 'PENDING',
    "userId" TEXT NOT NULL,
    "recipientEmail" TEXT NOT NULL,
    "verificationUrl" TEXT,
    "verificationUrlExpiresAt" TIMESTAMP(3),
    "providerEmailId" TEXT,
    "deliveryStatus" "EmailDeliveryStatus" NOT NULL DEFAULT 'UNKNOWN',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastError" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "lockedUntil" TIMESTAMP(3),
    "claimToken" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EventJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmailEvent" (
    "id" TEXT NOT NULL,
    "emailJobId" TEXT,
    "webhookEventId" TEXT NOT NULL,
    "providerEmailId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmailEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "EventJob_providerEmailId_key" ON "EventJob"("providerEmailId");

-- CreateIndex
CREATE UNIQUE INDEX "EventJob_idempotencyKey_key" ON "EventJob"("idempotencyKey");

-- CreateIndex
CREATE INDEX "EventJob_status_nextAttemptAt_idx" ON "EventJob"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "EventJob_status_lockedUntil_idx" ON "EventJob"("status", "lockedUntil");

-- CreateIndex
CREATE INDEX "EventJob_userId_action_createdAt_idx" ON "EventJob"("userId", "action", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "EmailEvent_webhookEventId_key" ON "EmailEvent"("webhookEventId");

-- CreateIndex
CREATE INDEX "EmailEvent_providerEmailId_idx" ON "EmailEvent"("providerEmailId");

-- CreateIndex
CREATE INDEX "EmailEvent_emailJobId_occurredAt_idx" ON "EmailEvent"("emailJobId", "occurredAt");

-- AddForeignKey
ALTER TABLE "EventJob" ADD CONSTRAINT "EventJob_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailEvent" ADD CONSTRAINT "EmailEvent_emailJobId_fkey" FOREIGN KEY ("emailJobId") REFERENCES "EventJob"("id") ON DELETE SET NULL ON UPDATE CASCADE;
