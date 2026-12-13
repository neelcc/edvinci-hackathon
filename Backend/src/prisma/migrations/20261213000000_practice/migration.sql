-- CreateEnum
CREATE TYPE "AssessmentStatus" AS ENUM ('OPEN', 'COMPLETED');

-- CreateTable
CREATE TABLE "Assessment" (
    "id" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "revision" TEXT NOT NULL,
    "source" JSONB NOT NULL,
    "questions" JSONB NOT NULL,
    "count" INTEGER NOT NULL,
    "threshold" INTEGER NOT NULL,
    "status" "AssessmentStatus" NOT NULL DEFAULT 'OPEN',
    "answers" JSONB,
    "score" INTEGER,
    "parentId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "submittedAt" TIMESTAMP(3),

    CONSTRAINT "Assessment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Assessment_parentId_key" ON "Assessment"("parentId");

-- CreateIndex
CREATE INDEX "Assessment_documentId_createdAt_idx" ON "Assessment"("documentId", "createdAt");

-- AddForeignKey
ALTER TABLE "Assessment" ADD CONSTRAINT "Assessment_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Assessment" ADD CONSTRAINT "Assessment_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "Assessment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
