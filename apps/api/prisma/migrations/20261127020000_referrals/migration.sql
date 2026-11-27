-- Indique e ganhe: código de indicação por empresa, quem indicou e meses grátis a aplicar na assinatura.
ALTER TABLE "tenants" ADD COLUMN "referralCode" TEXT;
ALTER TABLE "tenants" ADD COLUMN "referredByTenantId" TEXT;
ALTER TABLE "tenants" ADD COLUMN "referralRewardedAt" TIMESTAMP(3);
CREATE UNIQUE INDEX "tenants_referralCode_key" ON "tenants"("referralCode");
CREATE INDEX "tenants_referredByTenantId_idx" ON "tenants"("referredByTenantId");

ALTER TABLE "subscriptions" ADD COLUMN "freeMonthsPending" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "subscriptions" ADD COLUMN "freeMonthsUsed" INTEGER NOT NULL DEFAULT 0;
