-- AlterTable
ALTER TABLE "users" ADD COLUMN "tokenVersion" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "createdById" UUID;

-- CreateIndex
CREATE INDEX "users_createdById_idx" ON "users"("createdById");
