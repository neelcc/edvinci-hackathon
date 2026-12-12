/*
  Warnings:

  - Made the column `verificationUrl` on table `EventJob` required. This step will fail if there are existing NULL values in that column.
  - Made the column `verificationUrlExpiresAt` on table `EventJob` required. This step will fail if there are existing NULL values in that column.

*/
-- AlterTable
ALTER TABLE "EventJob" ALTER COLUMN "verificationUrl" SET NOT NULL,
ALTER COLUMN "verificationUrlExpiresAt" SET NOT NULL;
