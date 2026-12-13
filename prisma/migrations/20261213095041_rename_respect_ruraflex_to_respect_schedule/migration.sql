/*
  Warnings:

  - You are about to drop the column `respectRuraflex` on the `PumpTrigger` table. All the data in the column will be lost.

*/
-- AlterTable
ALTER TABLE "PumpTrigger" DROP COLUMN "respectRuraflex",
ADD COLUMN     "respectSchedule" BOOLEAN NOT NULL DEFAULT false;
