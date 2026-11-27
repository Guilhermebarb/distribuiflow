-- Pesquisa de satisfação (0 a 10) respondida pelo proprietário dentro do sistema.
CREATE TABLE "nps_responses" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "score" INTEGER NOT NULL,
    "comment" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "nps_responses_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "nps_responses_score_check" CHECK ("score" BETWEEN 0 AND 10)
);
CREATE INDEX "nps_responses_tenantId_createdAt_idx" ON "nps_responses"("tenantId", "createdAt");
ALTER TABLE "nps_responses" ADD CONSTRAINT "nps_responses_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Isolamento por empresa (mesma regra das outras tabelas com "tenantId")
ALTER TABLE "nps_responses" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "nps_responses" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "nps_responses"
  USING (coalesce(current_setting('app.tenant_id', true), '') = '' OR "tenantId" = current_setting('app.tenant_id', true))
  WITH CHECK (coalesce(current_setting('app.tenant_id', true), '') = '' OR "tenantId" = current_setting('app.tenant_id', true));
