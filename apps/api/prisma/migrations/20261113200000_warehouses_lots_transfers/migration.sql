ALTER TABLE "products" ADD COLUMN "tracksLots" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "cash_registers" ADD COLUMN "warehouseId" TEXT;
ALTER TABLE "goods_receipts" ADD COLUMN "warehouseId" TEXT;

CREATE TABLE "stock_lot_balances" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "lotId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "quantity" DECIMAL(18,3) NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "stock_lot_balances_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "stock_lot_balances_lotId_warehouseId_key" ON "stock_lot_balances"("lotId", "warehouseId");
CREATE INDEX "stock_lot_balances_tenantId_warehouseId_idx" ON "stock_lot_balances"("tenantId", "warehouseId");
ALTER TABLE "stock_lot_balances" ADD CONSTRAINT "stock_lot_balances_lotId_fkey" FOREIGN KEY ("lotId") REFERENCES "stock_lots"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "stock_movement_lots" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "movementId" TEXT NOT NULL,
    "lotId" TEXT NOT NULL,
    "quantity" DECIMAL(18,3) NOT NULL,
    CONSTRAINT "stock_movement_lots_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "stock_movement_lots_movementId_idx" ON "stock_movement_lots"("movementId");
CREATE INDEX "stock_movement_lots_tenantId_lotId_idx" ON "stock_movement_lots"("tenantId", "lotId");

CREATE TABLE "stock_transfers" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "fromWarehouseId" TEXT NOT NULL,
    "toWarehouseId" TEXT NOT NULL,
    "notes" TEXT,
    "userId" TEXT,
    "idempotencyKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "stock_transfers_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "stock_transfers_tenantId_number_key" ON "stock_transfers"("tenantId", "number");
CREATE UNIQUE INDEX "stock_transfers_tenantId_idempotencyKey_key" ON "stock_transfers"("tenantId", "idempotencyKey");

CREATE TABLE "stock_transfer_items" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "transferId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "quantity" DECIMAL(18,3) NOT NULL,
    "unitCost" DECIMAL(14,4) NOT NULL,
    CONSTRAINT "stock_transfer_items_pkey" PRIMARY KEY ("id")
);
ALTER TABLE "stock_transfer_items" ADD CONSTRAINT "stock_transfer_items_transferId_fkey" FOREIGN KEY ("transferId") REFERENCES "stock_transfers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
