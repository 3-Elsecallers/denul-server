-- CreateEnum
CREATE TYPE "AuditActorType" AS ENUM ('PATIENT', 'DOCTOR', 'PHARMACIST', 'RIDER', 'ADMIN', 'SYSTEM', 'PUBLIC');

-- CreateTable
CREATE TABLE "audit_log" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actor_type" "AuditActorType" NOT NULL,
    "actor_id" UUID,
    "action" TEXT NOT NULL,
    "resource_type" TEXT NOT NULL,
    "resource_id" TEXT NOT NULL,
    "ip" TEXT,
    "user_agent" TEXT,
    "metadata" JSONB,

    CONSTRAINT "audit_log_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "audit_log_resource_type_resource_id_idx" ON "audit_log"("resource_type", "resource_id");

-- CreateIndex
CREATE INDEX "audit_log_actor_id_idx" ON "audit_log"("actor_id");

-- CreateIndex
CREATE INDEX "audit_log_at_idx" ON "audit_log"("at");

-- Hand-written. Append-only (spec 000 §3.5): the app may insert and read audit entries,
-- never change or remove them. (The default privileges from "app_role" granted UPDATE/DELETE.)
REVOKE UPDATE, DELETE, TRUNCATE ON "audit_log" FROM denul_app;
