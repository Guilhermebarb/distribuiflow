-- Vasilhames retornáveis (cascos com clientes) e comodato de equipamentos.
ALTER TABLE "products" ADD COLUMN "containerTypeId" TEXT, ADD COLUMN "containerQty" DECIMAL(10,3) NOT NULL DEFAULT 0;

CREATE TABLE "container_types" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "depositPrice" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "container_types_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "container_types_tenantId_name_key" ON "container_types"("tenantId", "name");

CREATE TYPE "ContainerMovementType" AS ENUM ('OUT', 'RETURN', 'CHARGE', 'REVERSAL', 'ADJUST');
CREATE TABLE "container_movements" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "customerId" TEXT,
    "containerTypeId" TEXT NOT NULL,
    "type" "ContainerMovementType" NOT NULL,
    "quantity" DECIMAL(12,3) NOT NULL,
    "saleId" TEXT,
    "receivableId" TEXT,
    "note" TEXT,
    "userId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "container_movements_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "container_movements_tenantId_customerId_containerTypeId_idx" ON "container_movements"("tenantId", "customerId", "containerTypeId");
CREATE INDEX "container_movements_tenantId_saleId_idx" ON "container_movements"("tenantId", "saleId");

CREATE TYPE "AssetStatus" AS ENUM ('AVAILABLE', 'LOANED', 'MAINTENANCE', 'RETIRED');
CREATE TABLE "assets" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "serial" TEXT,
    "value" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "status" "AssetStatus" NOT NULL DEFAULT 'AVAILABLE',
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "assets_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "assets_tenantId_code_key" ON "assets"("tenantId", "code");

CREATE TABLE "asset_loans" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expectedReturnAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "minMonthlyPurchase" DECIMAL(14,2),
    "notes" TEXT,
    "returnNotes" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "asset_loans_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "asset_loans_tenantId_assetId_idx" ON "asset_loans"("tenantId", "assetId");
CREATE INDEX "asset_loans_tenantId_customerId_idx" ON "asset_loans"("tenantId", "customerId");
-- Um equipamento só pode estar emprestado para um cliente por vez.
CREATE UNIQUE INDEX "asset_loans_one_active" ON "asset_loans"("assetId") WHERE "endedAt" IS NULL;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['container_types', 'container_movements', 'assets', 'asset_loans'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (coalesce(current_setting(''app.tenant_id'', true), '''') = '''' OR "tenantId" = current_setting(''app.tenant_id'', true)) WITH CHECK (coalesce(current_setting(''app.tenant_id'', true), '''') = '''' OR "tenantId" = current_setting(''app.tenant_id'', true))',
      t);
  END LOOP;
END $$;
