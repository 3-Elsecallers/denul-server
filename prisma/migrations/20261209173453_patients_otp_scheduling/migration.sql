-- CreateEnum
CREATE TYPE "OtpPurpose" AS ENUM ('LOGIN', 'PHONE_VERIFY', 'EMAIL_VERIFY');

-- CreateEnum
CREATE TYPE "Sex" AS ENUM ('MALE', 'FEMALE');

-- CreateEnum
CREATE TYPE "ConsentType" AS ENUM ('TERMS', 'PRIVACY', 'DATA_PROCESSING', 'REFUND_POLICY');

-- AlterTable
ALTER TABLE "clinic_settings" ADD COLUMN     "booking_horizon_days" INTEGER NOT NULL DEFAULT 30,
ADD COLUMN     "min_booking_notice_minutes" INTEGER NOT NULL DEFAULT 120;

-- AlterTable
ALTER TABLE "user" ALTER COLUMN "email" DROP NOT NULL;

-- CreateTable
CREATE TABLE "otp_challenge" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "purpose" "OtpPurpose" NOT NULL,
    "target" TEXT NOT NULL,
    "user_id" UUID,
    "code_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "consumed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "otp_challenge_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "patient" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "user_id" UUID NOT NULL,
    "full_name" TEXT NOT NULL,
    "date_of_birth" DATE NOT NULL,
    "sex" "Sex" NOT NULL,
    "ghana_card_encrypted" TEXT NOT NULL,
    "ghana_card_hash" TEXT NOT NULL,
    "ghana_card_masked" TEXT NOT NULL,
    "ghana_post_gps" TEXT NOT NULL,
    "address_landmark" TEXT,
    "city" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "patient_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "consent" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "patient_id" UUID NOT NULL,
    "type" "ConsentType" NOT NULL,
    "version" TEXT NOT NULL,
    "accepted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ip" TEXT,

    CONSTRAINT "consent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "availability_rule" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "doctor_id" UUID NOT NULL,
    "weekday" INTEGER NOT NULL,
    "start_time_local" TEXT NOT NULL,
    "end_time_local" TEXT NOT NULL,
    "effective_from" DATE NOT NULL,
    "effective_to" DATE,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "availability_rule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "availability_exception" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "doctor_id" UUID NOT NULL,
    "starts_at" TIMESTAMPTZ(6) NOT NULL,
    "ends_at" TIMESTAMPTZ(6) NOT NULL,
    "reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "availability_exception_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "otp_challenge_purpose_target_created_at_idx" ON "otp_challenge"("purpose", "target", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "patient_user_id_key" ON "patient"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "patient_ghana_card_hash_key" ON "patient"("ghana_card_hash");

-- CreateIndex
CREATE UNIQUE INDEX "consent_patient_id_type_version_key" ON "consent"("patient_id", "type", "version");

-- CreateIndex
CREATE INDEX "availability_rule_doctor_id_weekday_idx" ON "availability_rule"("doctor_id", "weekday");

-- CreateIndex
CREATE INDEX "availability_exception_doctor_id_starts_at_idx" ON "availability_exception"("doctor_id", "starts_at");

-- AddForeignKey
ALTER TABLE "otp_challenge" ADD CONSTRAINT "otp_challenge_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consent" ADD CONSTRAINT "consent_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patient"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-written (Prisma can't express these).
ALTER TABLE "otp_challenge" ADD CONSTRAINT "otp_challenge_code_hash_hmac" CHECK ("code_hash" ~ '^[0-9a-f]{64}$');
ALTER TABLE "otp_challenge" ADD CONSTRAINT "otp_challenge_attempts_range" CHECK ("attempts" BETWEEN 0 AND 5);

ALTER TABLE "patient" ADD CONSTRAINT "patient_ghana_card_hash_hmac" CHECK ("ghana_card_hash" ~ '^[0-9a-f]{64}$');
-- Never plaintext: the stored form is versioned ciphertext (ADR-0017).
ALTER TABLE "patient" ADD CONSTRAINT "patient_ghana_card_encrypted_format" CHECK ("ghana_card_encrypted" ~ '^v1\.[A-Za-z0-9_-]+$');
ALTER TABLE "patient" ADD CONSTRAINT "patient_date_of_birth_past" CHECK ("date_of_birth" <= CURRENT_DATE);
-- Consents are a legal record: append-only for the application role.
REVOKE UPDATE, DELETE, TRUNCATE ON "consent" FROM denul_app;

ALTER TABLE "clinic_settings" ADD CONSTRAINT "clinic_settings_booking_window_positive"
  CHECK ("booking_horizon_days" > 0 AND "min_booking_notice_minutes" >= 0);

ALTER TABLE "availability_rule" ADD CONSTRAINT "availability_rule_weekday_range" CHECK ("weekday" BETWEEN 0 AND 6);
ALTER TABLE "availability_rule" ADD CONSTRAINT "availability_rule_times_format"
  CHECK ("start_time_local" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND "end_time_local" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');
-- "HH:MM" strings compare correctly as text.
ALTER TABLE "availability_rule" ADD CONSTRAINT "availability_rule_start_before_end" CHECK ("start_time_local" < "end_time_local");
ALTER TABLE "availability_rule" ADD CONSTRAINT "availability_rule_effective_range"
  CHECK ("effective_to" IS NULL OR "effective_to" >= "effective_from");
ALTER TABLE "availability_exception" ADD CONSTRAINT "availability_exception_range" CHECK ("ends_at" > "starts_at");
