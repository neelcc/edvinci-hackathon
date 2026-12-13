-- CreateEnum
CREATE TYPE "RecallStatus" AS ENUM ('PAUSED', 'ACTIVE', 'ENDED', 'COMPLETED');

-- CreateTable
CREATE TABLE "RecallSession" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "revision" TEXT NOT NULL,
    "sectionId" TEXT NOT NULL,
    "topic" TEXT NOT NULL,
    "status" "RecallStatus" NOT NULL DEFAULT 'PAUSED',
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),
    "evidence" JSONB NOT NULL,
    "turns" JSONB NOT NULL DEFAULT '[]',
    "incomplete" BOOLEAN NOT NULL DEFAULT false,
    "feedback" JSONB,
    "lease" TEXT,
    "leaseUntil" TIMESTAMP(3),

    CONSTRAINT "RecallSession_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RecallSession_userId_documentId_startedAt_idx" ON "RecallSession"("userId", "documentId", "startedAt");

-- CreateIndex
CREATE UNIQUE INDEX "RecallSession_userId_clientId_key" ON "RecallSession"("userId", "clientId");

-- AddForeignKey
ALTER TABLE "RecallSession" ADD CONSTRAINT "RecallSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecallSession" ADD CONSTRAINT "RecallSession_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE CASCADE ON UPDATE CASCADE;
