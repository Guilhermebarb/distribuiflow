-- PDV sem internet: vendas registradas depois guardam a hora real, o identificador local e as divergências.
ALTER TABLE "sales" ADD COLUMN "offlineAt" TIMESTAMP(3), ADD COLUMN "offlineRef" TEXT, ADD COLUMN "offlineFlags" JSONB;
CREATE INDEX "sales_tenantId_offlineAt_idx" ON "sales"("tenantId", "offlineAt") WHERE "offlineAt" IS NOT NULL;
