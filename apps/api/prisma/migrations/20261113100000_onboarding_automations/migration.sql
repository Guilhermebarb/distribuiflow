ALTER TABLE "company_settings" ADD COLUMN "onboardingDismissedAt" TIMESTAMP(3);
ALTER TABLE "company_settings" ADD COLUMN "automations" JSONB;
ALTER TABLE "company_settings" ADD COLUMN "automationsState" JSONB;
