-- CreateEnum
CREATE TYPE "PumpRuraflexMode" AS ENUM ('ALL_HOURS', 'GREEN_ORANGE', 'GREEN_ONLY');

-- AlterEnum
ALTER TYPE "PumpCommandSource" ADD VALUE 'RURAFLEX';

-- AlterTable
ALTER TABLE "Pump" ADD COLUMN     "ruraflexMode" "PumpRuraflexMode" NOT NULL DEFAULT 'ALL_HOURS';

-- AlterTable
ALTER TABLE "PumpSchedule" ALTER COLUMN "endTime" DROP NOT NULL;
