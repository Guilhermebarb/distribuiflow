-- "Chamar hoje": registro de quando a loja já chamou o cliente para a recompra (evita chamar de novo).
CREATE TABLE "repurchase_contacts" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "containerTypeId" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "userId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "repurchase_contacts_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "repurchase_contacts_tenantId_customerId_idx" ON "repurchase_contacts"("tenantId", "customerId");

-- Isolamento por empresa (mesma regra das outras tabelas com "tenantId")
ALTER TABLE "repurchase_contacts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "repurchase_contacts" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "repurchase_contacts"
  USING (coalesce(current_setting('app.tenant_id', true), '') = '' OR "tenantId" = current_setting('app.tenant_id', true))
  WITH CHECK (coalesce(current_setting('app.tenant_id', true), '') = '' OR "tenantId" = current_setting('app.tenant_id', true));
