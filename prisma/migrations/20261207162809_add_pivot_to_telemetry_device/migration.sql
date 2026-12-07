-- AlterTable
ALTER TABLE "TelemetryDevice" ADD COLUMN     "pivotId" TEXT;

-- AddForeignKey
ALTER TABLE "TelemetryDevice" ADD CONSTRAINT "TelemetryDevice_pivotId_fkey" FOREIGN KEY ("pivotId") REFERENCES "Pivot"("id") ON DELETE SET NULL ON UPDATE CASCADE;
