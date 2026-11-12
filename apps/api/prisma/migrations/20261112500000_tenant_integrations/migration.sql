ALTER TABLE "payment_transactions" ADD COLUMN "receivableId" TEXT;
ALTER TABLE "payment_transactions" ADD COLUMN "dueDate" TIMESTAMP(3);
ALTER TABLE "payment_transactions" ADD COLUMN "invoiceUrl" TEXT;
ALTER TABLE "payment_transactions" ADD COLUMN "boletoUrl" TEXT;
ALTER TABLE "payment_transactions" ADD COLUMN "boletoLine" TEXT;
ALTER TABLE "payment_transactions" ADD COLUMN "pixQrImage" TEXT;
CREATE INDEX "payment_transactions_tenantId_receivableId_idx" ON "payment_transactions"("tenantId", "receivableId");

CREATE TABLE "tenant_integrations" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "environment" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "apiKeyEnc" TEXT NOT NULL,
    "webhookId" TEXT NOT NULL,
    "webhookTokenEnc" TEXT,
    "accountName" TEXT,
    "config" JSONB,
    "lastCheckAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "tenant_integrations_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "tenant_integrations_webhookId_key" ON "tenant_integrations"("webhookId");
CREATE UNIQUE INDEX "tenant_integrations_tenantId_provider_key" ON "tenant_integrations"("tenantId", "provider");
