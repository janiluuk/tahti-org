-- AlterTable
ALTER TABLE "channel"."RadioShowTheme" ADD COLUMN     "bpmMax" INTEGER,
ADD COLUMN     "bpmMin" INTEGER,
ADD COLUMN     "tags" TEXT[] DEFAULT ARRAY[]::TEXT[];
