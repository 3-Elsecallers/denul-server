-- CreateTable
CREATE TABLE "clinic_settings" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "clinic_name" TEXT NOT NULL,
    "legal_name" TEXT NOT NULL,
    "logo_url" TEXT,
    "primary_color" TEXT NOT NULL,
    "accent_color" TEXT NOT NULL,
    "contact_phone" TEXT NOT NULL,
    "contact_email" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "terms_version" TEXT NOT NULL,
    "privacy_version" TEXT NOT NULL,
    "refund_policy_version" TEXT NOT NULL,
    "booking_hold_minutes" INTEGER NOT NULL DEFAULT 10,
    "order_payment_hold_minutes" INTEGER NOT NULL DEFAULT 30,
    "no_show_grace_minutes" INTEGER NOT NULL DEFAULT 15,
    "reschedule_cutoff_hours" INTEGER NOT NULL DEFAULT 24,
    "max_patient_reschedules" INTEGER NOT NULL DEFAULT 1,
    "early_start_minutes" INTEGER NOT NULL DEFAULT 10,
    "max_reschedule_options" INTEGER NOT NULL DEFAULT 3,
    "reschedule_option_cutoff_minutes" INTEGER NOT NULL DEFAULT 60,
    "no_show_dispute_window_hours" INTEGER NOT NULL DEFAULT 48,
    "prescription_validity_days" INTEGER NOT NULL DEFAULT 30,
    "release_code_ttl_minutes" INTEGER NOT NULL DEFAULT 30,
    "release_code_max_attempts" INTEGER NOT NULL DEFAULT 5,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "clinic_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "consultation_type" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "name" TEXT NOT NULL,
    "description" TEXT,
    "duration_minutes" INTEGER NOT NULL,
    "fee_pesewas" INTEGER NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "consultation_type_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "consultation_type_name_key" ON "consultation_type"("name");

-- Hand-written (Prisma can't express CHECK constraints).
-- Exactly one settings row per deployment (ADR-0001: one clinic per deployment).
ALTER TABLE "clinic_settings" ADD CONSTRAINT "clinic_settings_singleton" CHECK ("id" = 1);
ALTER TABLE "clinic_settings" ADD CONSTRAINT "clinic_settings_colours"
  CHECK ("primary_color" ~ '^#[0-9a-fA-F]{6}$' AND "accent_color" ~ '^#[0-9a-fA-F]{6}$');
ALTER TABLE "clinic_settings" ADD CONSTRAINT "clinic_settings_positive_values" CHECK (
  "booking_hold_minutes" > 0 AND "order_payment_hold_minutes" > 0 AND "no_show_grace_minutes" > 0
  AND "reschedule_cutoff_hours" >= 0 AND "max_patient_reschedules" >= 0 AND "early_start_minutes" >= 0
  AND "max_reschedule_options" > 0 AND "reschedule_option_cutoff_minutes" >= 0
  AND "no_show_dispute_window_hours" >= 0 AND "prescription_validity_days" > 0
  AND "release_code_ttl_minutes" > 0 AND "release_code_max_attempts" > 0
);
-- Money is integer pesewas (ADR-0003); never negative.
ALTER TABLE "consultation_type" ADD CONSTRAINT "consultation_type_fee_non_negative" CHECK ("fee_pesewas" >= 0);
ALTER TABLE "consultation_type" ADD CONSTRAINT "consultation_type_duration_range"
  CHECK ("duration_minutes" BETWEEN 5 AND 240);
