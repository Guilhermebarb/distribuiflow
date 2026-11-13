-- Comandas e mesas: consumo lançado aos poucos e fechado no PDV; taxa de serviço na venda; perfil Garçom.
ALTER TABLE "company_settings" ADD COLUMN "tabs" JSONB;
ALTER TABLE "sales" ADD COLUMN "serviceFee" DECIMAL(14,2) NOT NULL DEFAULT 0, ADD COLUMN "tabId" TEXT;

CREATE TYPE "TabStatus" AS ENUM ('OPEN', 'CLOSED', 'CANCELLED');
CREATE TABLE "tabs" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "label" TEXT NOT NULL,
    "customerId" TEXT,
    "people" INTEGER NOT NULL DEFAULT 1,
    "status" "TabStatus" NOT NULL DEFAULT 'OPEN',
    "notes" TEXT,
    "openedById" TEXT NOT NULL,
    "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedAt" TIMESTAMP(3),
    "saleId" TEXT,
    CONSTRAINT "tabs_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "tabs_tenantId_number_key" ON "tabs"("tenantId", "number");
CREATE INDEX "tabs_tenantId_status_idx" ON "tabs"("tenantId", "status");
-- Não pode haver duas comandas abertas com o mesmo nome (ex.: "Mesa 5").
CREATE UNIQUE INDEX "tabs_open_label" ON "tabs"("tenantId", lower("label")) WHERE "status" = 'OPEN';

CREATE TABLE "tab_items" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "tabId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "unitCode" TEXT NOT NULL,
    "quantity" DECIMAL(18,3) NOT NULL,
    "unitPrice" DECIMAL(14,2) NOT NULL,
    "total" DECIMAL(14,2) NOT NULL,
    "notes" TEXT,
    "addedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelledAt" TIMESTAMP(3),
    "cancelledById" TEXT,
    "cancelReason" TEXT,
    CONSTRAINT "tab_items_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "tab_items_tenantId_tabId_idx" ON "tab_items"("tenantId", "tabId");
ALTER TABLE "tab_items" ADD CONSTRAINT "tab_items_tabId_fkey" FOREIGN KEY ("tabId") REFERENCES "tabs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['tabs', 'tab_items'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (coalesce(current_setting(''app.tenant_id'', true), '''') = '''' OR "tenantId" = current_setting(''app.tenant_id'', true)) WITH CHECK (coalesce(current_setting(''app.tenant_id'', true), '''') = '''' OR "tenantId" = current_setting(''app.tenant_id'', true))',
      t);
  END LOOP;
END $$;

-- Permissões novas e perfil Garçom nas empresas já existentes.
INSERT INTO "permissions" ("key", "description") VALUES
  ('tabs.operate', 'Abrir comandas/mesas e lançar itens'),
  ('tabs.cancel_item', 'Cancelar itens já lançados em comandas')
ON CONFLICT ("key") DO NOTHING;

INSERT INTO "role_permissions" ("roleId", "permissionKey")
SELECT r."id", p.k FROM "roles" r
CROSS JOIN (VALUES ('tabs.operate'), ('tabs.cancel_item')) AS p(k)
WHERE r."isSystem" = true AND r."key" IN ('owner', 'admin', 'manager')
ON CONFLICT DO NOTHING;

INSERT INTO "role_permissions" ("roleId", "permissionKey")
SELECT r."id", 'tabs.operate' FROM "roles" r
WHERE r."isSystem" = true AND r."key" = 'cashier'
ON CONFLICT DO NOTHING;

INSERT INTO "roles" ("id", "tenantId", "key", "name", "isSystem", "createdAt")
SELECT 'wtr_' || substr(md5(t."id" || 'waiter'), 1, 21), t."id", 'waiter', 'Garçom', true, CURRENT_TIMESTAMP
FROM "tenants" t
WHERE NOT EXISTS (SELECT 1 FROM "roles" r WHERE r."tenantId" = t."id" AND r."key" = 'waiter');

INSERT INTO "role_permissions" ("roleId", "permissionKey")
SELECT r."id", p.k FROM "roles" r
CROSS JOIN (VALUES ('products.view'), ('tabs.operate')) AS p(k)
WHERE r."key" = 'waiter' AND r."isSystem" = true
ON CONFLICT DO NOTHING;
