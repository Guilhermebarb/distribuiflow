-- Entregas e rotas: romaneio, paradas, perfil Entregador.
CREATE TABLE "delivery_routes" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PLANNED',
    "driverId" TEXT,
    "vehicle" TEXT,
    "notes" TEXT,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "settledAt" TIMESTAMP(3),
    "settledById" TEXT,
    "cashExpected" DECIMAL(14,2),
    "cashReceived" DECIMAL(14,2),
    "cashDifference" DECIMAL(14,2),
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "delivery_routes_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "delivery_routes_tenantId_number_key" ON "delivery_routes"("tenantId", "number");
CREATE INDEX "delivery_routes_tenantId_status_idx" ON "delivery_routes"("tenantId", "status");
CREATE INDEX "delivery_routes_tenantId_driverId_status_idx" ON "delivery_routes"("tenantId", "driverId", "status");

CREATE TABLE "delivery_stops" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "routeId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "deliveredAt" TIMESTAMP(3),
    "failReason" TEXT,
    "payments" JSONB,
    "onAccount" BOOLEAN NOT NULL DEFAULT false,
    "receiverName" TEXT,
    "latitude" DOUBLE PRECISION,
    "longitude" DOUBLE PRECISION,
    "notes" TEXT,
    "settled" BOOLEAN NOT NULL DEFAULT false,
    CONSTRAINT "delivery_stops_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "delivery_stops_routeId_orderId_key" ON "delivery_stops"("routeId", "orderId");
CREATE INDEX "delivery_stops_tenantId_orderId_idx" ON "delivery_stops"("tenantId", "orderId");
ALTER TABLE "delivery_stops" ADD CONSTRAINT "delivery_stops_routeId_fkey" FOREIGN KEY ("routeId") REFERENCES "delivery_routes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['delivery_routes', 'delivery_stops'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (coalesce(current_setting(''app.tenant_id'', true), '''') = '''' OR "tenantId" = current_setting(''app.tenant_id'', true)) WITH CHECK (coalesce(current_setting(''app.tenant_id'', true), '''') = '''' OR "tenantId" = current_setting(''app.tenant_id'', true))',
      t);
  END LOOP;
END $$;

-- Permissões novas e perfil Entregador nas empresas já existentes.
INSERT INTO "permissions" ("key", "description") VALUES
  ('deliveries.manage', 'Montar rotas de entrega e fazer o acerto dos entregadores'),
  ('deliveries.driver', 'Ver e registrar as próprias entregas (entregador)')
ON CONFLICT ("key") DO NOTHING;

INSERT INTO "role_permissions" ("roleId", "permissionKey")
SELECT r."id", p.k FROM "roles" r
CROSS JOIN (VALUES ('deliveries.manage'), ('deliveries.driver')) AS p(k)
WHERE r."isSystem" = true AND r."key" IN ('owner', 'admin')
ON CONFLICT DO NOTHING;

INSERT INTO "role_permissions" ("roleId", "permissionKey")
SELECT r."id", 'deliveries.manage' FROM "roles" r
WHERE r."isSystem" = true AND r."key" = 'manager'
ON CONFLICT DO NOTHING;

INSERT INTO "roles" ("id", "tenantId", "key", "name", "isSystem", "createdAt")
SELECT 'drv_' || substr(md5(t."id" || 'driver'), 1, 21), t."id", 'driver', 'Entregador', true, CURRENT_TIMESTAMP
FROM "tenants" t
WHERE NOT EXISTS (SELECT 1 FROM "roles" r WHERE r."tenantId" = t."id" AND r."key" = 'driver');

INSERT INTO "role_permissions" ("roleId", "permissionKey")
SELECT r."id", 'deliveries.driver' FROM "roles" r WHERE r."key" = 'driver' AND r."isSystem" = true
ON CONFLICT DO NOTHING;
