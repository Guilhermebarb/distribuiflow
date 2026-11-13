-- Fidelidade (cashback): configuração e extrato por cliente.
ALTER TABLE "company_settings" ADD COLUMN "loyalty" JSONB;

CREATE TYPE "LoyaltyEntryType" AS ENUM ('EARN', 'REDEEM', 'EXPIRE', 'REVERSAL', 'ADJUST');

CREATE TABLE "loyalty_entries" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "type" "LoyaltyEntryType" NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "saleId" TEXT,
    "note" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "loyalty_entries_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "loyalty_entries_tenantId_customerId_createdAt_idx" ON "loyalty_entries"("tenantId", "customerId", "createdAt");
CREATE INDEX "loyalty_entries_tenantId_saleId_idx" ON "loyalty_entries"("tenantId", "saleId");

ALTER TABLE "loyalty_entries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "loyalty_entries" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "loyalty_entries"
  USING (coalesce(current_setting('app.tenant_id', true), '') = '' OR "tenantId" = current_setting('app.tenant_id', true))
  WITH CHECK (coalesce(current_setting('app.tenant_id', true), '') = '' OR "tenantId" = current_setting('app.tenant_id', true));
