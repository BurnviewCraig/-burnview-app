-- AlterTable
ALTER TABLE "TelemetryDevice" ADD COLUMN     "calibrationPoints" JSONB,
ADD COLUMN     "calibrationUnit" TEXT;
