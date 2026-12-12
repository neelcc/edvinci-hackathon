/*
  Warnings:

  - Added the required column `subject` to the `EventJob` table without a default value. This is not possible if the table is not empty.

*/
-- AlterTable
ALTER TABLE "EventJob" ADD COLUMN     "subject" TEXT NOT NULL;
