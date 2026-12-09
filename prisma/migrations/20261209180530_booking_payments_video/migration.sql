-- CreateEnum
CREATE TYPE "PaymentPurpose" AS ENUM ('APPOINTMENT', 'ORDER');

-- CreateEnum
CREATE TYPE "PaymentStatus" AS ENUM ('INITIALIZED', 'SUCCEEDED', 'FAILED', 'ABANDONED');

-- CreateEnum
CREATE TYPE "AppointmentStatus" AS ENUM ('pending_payment', 'confirmed', 'in_progress', 'completed', 'expired', 'cancelled_by_patient', 'cancelled_by_clinic', 'patient_no_show', 'no_show_disputed', 'doctor_no_show_reported', 'doctor_no_show', 'reschedule_proposed');

-- CreateEnum
CREATE TYPE "MeetingProvider" AS ENUM ('GOOGLE_MEET', 'FAKE');

-- CreateEnum
CREATE TYPE "VideoMeetingStatus" AS ENUM ('PENDING', 'CREATED', 'FAILED', 'CANCELLED');

-- CreateTable
CREATE TABLE "intake" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "appointment_id" UUID NOT NULL,
    "reason_for_visit" TEXT NOT NULL,
    "symptoms" TEXT NOT NULL,
    "symptom_duration_text" TEXT,
    "additional_notes" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "intake_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "purpose" "PaymentPurpose" NOT NULL,
    "subject_id" UUID NOT NULL,
    "amount_pesewas" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'GHS',
    "paystack_reference" TEXT NOT NULL,
    "authorization_url" TEXT,
    "status" "PaymentStatus" NOT NULL DEFAULT 'INITIALIZED',
    "channel" TEXT,
    "paid_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "payment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "webhook_event" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "provider" TEXT NOT NULL,
    "event_type" TEXT NOT NULL,
    "event_key" TEXT NOT NULL,
    "reference" TEXT,
    "payload" JSONB NOT NULL,
    "signature_valid" BOOLEAN NOT NULL,
    "received_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processed_at" TIMESTAMPTZ(6),

    CONSTRAINT "webhook_event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "appointment" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "patient_id" UUID NOT NULL,
    "doctor_id" UUID NOT NULL,
    "consultation_type_id" UUID NOT NULL,
    "starts_at" TIMESTAMPTZ(6) NOT NULL,
    "ends_at" TIMESTAMPTZ(6) NOT NULL,
    "status" "AppointmentStatus" NOT NULL,
    "fee_pesewas" INTEGER NOT NULL,
    "hold_expires_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "appointment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "appointment_event" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "appointment_id" UUID NOT NULL,
    "transition" TEXT NOT NULL,
    "from_status" "AppointmentStatus",
    "to_status" "AppointmentStatus" NOT NULL,
    "actor_type" TEXT NOT NULL,
    "actor_id" UUID,
    "reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "appointment_event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "video_meeting" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "appointment_id" UUID NOT NULL,
    "provider" "MeetingProvider" NOT NULL,
    "doctor_user_id" UUID NOT NULL,
    "patient_user_id" UUID NOT NULL,
    "starts_at" TIMESTAMPTZ(6) NOT NULL,
    "ends_at" TIMESTAMPTZ(6) NOT NULL,
    "calendar_event_id" TEXT,
    "meet_url" TEXT,
    "status" "VideoMeetingStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "video_meeting_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "intake_appointment_id_key" ON "intake"("appointment_id");

-- CreateIndex
CREATE UNIQUE INDEX "payment_paystack_reference_key" ON "payment"("paystack_reference");

-- CreateIndex
CREATE UNIQUE INDEX "payment_purpose_subject_id_key" ON "payment"("purpose", "subject_id");

-- CreateIndex
CREATE INDEX "webhook_event_reference_idx" ON "webhook_event"("reference");

-- CreateIndex
CREATE INDEX "appointment_doctor_id_starts_at_idx" ON "appointment"("doctor_id", "starts_at");

-- CreateIndex
CREATE INDEX "appointment_patient_id_starts_at_idx" ON "appointment"("patient_id", "starts_at");

-- CreateIndex
CREATE INDEX "appointment_event_appointment_id_created_at_idx" ON "appointment_event"("appointment_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "video_meeting_appointment_id_key" ON "video_meeting"("appointment_id");

-- AddForeignKey
ALTER TABLE "appointment_event" ADD CONSTRAINT "appointment_event_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "appointment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-written (Prisma can't express these).

-- No double booking (CLAUDE.md, domain-model.md §2.5): a doctor's active appointments can't
-- overlap. Terminal statuses and reschedule_proposed free the slot. btree_gist is a trusted
-- extension, so the database owner can create it.
CREATE EXTENSION IF NOT EXISTS btree_gist;
ALTER TABLE "appointment" ADD CONSTRAINT "appointment_no_overlap"
  EXCLUDE USING gist ("doctor_id" WITH =, tstzrange("starts_at", "ends_at") WITH &&)
  WHERE ("status" IN ('pending_payment', 'confirmed', 'in_progress'));
-- One unpaid booking per patient at a time (ADR-0021).
CREATE UNIQUE INDEX "appointment_one_pending_per_patient" ON "appointment" ("patient_id")
  WHERE "status" = 'pending_payment';
ALTER TABLE "appointment" ADD CONSTRAINT "appointment_time_range" CHECK ("ends_at" > "starts_at");
ALTER TABLE "appointment" ADD CONSTRAINT "appointment_fee_nonnegative" CHECK ("fee_pesewas" >= 0);
ALTER TABLE "appointment" ADD CONSTRAINT "appointment_hold_only_while_pending"
  CHECK (("status" = 'pending_payment') = ("hold_expires_at" IS NOT NULL));
REVOKE UPDATE, DELETE, TRUNCATE ON "appointment_event" FROM denul_app;

ALTER TABLE "payment" ADD CONSTRAINT "payment_amount_positive" CHECK ("amount_pesewas" > 0);
ALTER TABLE "payment" ADD CONSTRAINT "payment_currency_ghs" CHECK ("currency" = 'GHS');
ALTER TABLE "payment" ADD CONSTRAINT "payment_paid_at_iff_succeeded"
  CHECK (("status" = 'SUCCEEDED') = ("paid_at" IS NOT NULL));

-- Idempotency among genuine events only: a forged event (invalid signature) can't claim a key.
CREATE UNIQUE INDEX "webhook_event_valid_key" ON "webhook_event" ("provider", "event_key")
  WHERE "signature_valid";
-- Stored as received: the application may only mark an event processed.
REVOKE UPDATE, DELETE, TRUNCATE ON "webhook_event" FROM denul_app;
GRANT UPDATE ("processed_at") ON "webhook_event" TO denul_app;

ALTER TABLE "video_meeting" ADD CONSTRAINT "video_meeting_time_range" CHECK ("ends_at" > "starts_at");
ALTER TABLE "video_meeting" ADD CONSTRAINT "video_meeting_url_when_created"
  CHECK (("status" = 'CREATED') = ("meet_url" IS NOT NULL));
