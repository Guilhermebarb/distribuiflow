-- Vendedor externo: carteira, visitas, metas, canal e perfil.
ALTER TYPE "OrderChannel" ADD VALUE IF NOT EXISTS 'FIELD_SALES';

ALTER TABLE "customers" ADD COLUMN "sellerId" TEXT;
ALTER TABLE "customers" ADD COLUMN "visitWeekdays" INTEGER[] DEFAULT ARRAY[]::INTEGER[];
CREATE INDEX "customers_tenantId_sellerId_idx" ON "customers"("tenantId", "sellerId");
ALTER TABLE "orders" ADD COLUMN "sellerId" TEXT;
CREATE INDEX "orders_tenantId_sellerId_idx" ON "orders"("tenantId", "sellerId");

CREATE TABLE "field_visits" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "reason" TEXT,
    "orderId" TEXT,
    "latitude" DOUBLE PRECISION,
    "longitude" DOUBLE PRECISION,
    "notes" TEXT,
    "clientRef" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "field_visits_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "field_visits_tenantId_clientRef_key" ON "field_visits"("tenantId", "clientRef");
CREATE INDEX "field_visits_tenantId_sellerId_createdAt_idx" ON "field_visits"("tenantId", "sellerId", "createdAt");
CREATE INDEX "field_visits_tenantId_customerId_idx" ON "field_visits"("tenantId", "customerId");

CREATE TABLE "seller_goals" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "seller_goals_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "seller_goals_tenantId_sellerId_month_key" ON "seller_goals"("tenantId", "sellerId", "month");

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['field_visits', 'seller_goals'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (coalesce(current_setting(''app.tenant_id'', true), '''') = '''' OR "tenantId" = current_setting(''app.tenant_id'', true)) WITH CHECK (coalesce(current_setting(''app.tenant_id'', true), '''') = '''' OR "tenantId" = current_setting(''app.tenant_id'', true))',
      t);
  END LOOP;
END $$;

INSERT INTO "permissions" ("key", "description") VALUES
  ('field.sell', 'Vender em campo (carteira própria de clientes, visitas e pedidos)'),
  ('field.manage', 'Gerenciar vendedores externos: carteiras, metas e visitas')
ON CONFLICT ("key") DO NOTHING;

INSERT INTO "role_permissions" ("roleId", "permissionKey")
SELECT r."id", p.k FROM "roles" r CROSS JOIN (VALUES ('field.sell'), ('field.manage')) AS p(k)
WHERE r."isSystem" = true AND r."key" IN ('owner', 'admin')
ON CONFLICT DO NOTHING;

INSERT INTO "role_permissions" ("roleId", "permissionKey")
SELECT r."id", 'field.manage' FROM "roles" r WHERE r."isSystem" = true AND r."key" = 'manager'
ON CONFLICT DO NOTHING;

INSERT INTO "roles" ("id", "tenantId", "key", "name", "isSystem", "createdAt")
SELECT 'sel_' || substr(md5(t."id" || 'seller'), 1, 21), t."id", 'seller', 'Vendedor externo', true, CURRENT_TIMESTAMP
FROM "tenants" t
WHERE NOT EXISTS (SELECT 1 FROM "roles" r WHERE r."tenantId" = t."id" AND r."key" = 'seller');

INSERT INTO "role_permissions" ("roleId", "permissionKey")
SELECT r."id", 'field.sell' FROM "roles" r WHERE r."key" = 'seller' AND r."isSystem" = true
ON CONFLICT DO NOTHING;
