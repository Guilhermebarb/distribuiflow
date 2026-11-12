-- CreateEnum
CREATE TYPE "OrderStatus" AS ENUM ('NEW', 'CONFIRMED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "OrderChannel" AS ENUM ('WHATSAPP', 'PHONE', 'COUNTER', 'ONLINE_LINK', 'IFOOD', 'ZE_DELIVERY', 'RAPPI', 'AIQFOME', 'OTHER');

-- AlterTable
ALTER TABLE "company_settings" ADD COLUMN     "orderLinkDeliveryFee" DECIMAL(14,2) NOT NULL DEFAULT 0,
ADD COLUMN     "orderLinkEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "orderLinkMessage" TEXT,
ADD COLUMN     "orderLinkMinValue" DECIMAL(14,2) NOT NULL DEFAULT 0,
ADD COLUMN     "orderLinkWhatsapp" TEXT;

-- AlterTable
ALTER TABLE "sales" ADD COLUMN     "deliveryFee" DECIMAL(14,2) NOT NULL DEFAULT 0,
ADD COLUMN     "orderId" TEXT;

-- CreateTable
CREATE TABLE "orders" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "channel" "OrderChannel" NOT NULL,
    "externalRef" TEXT,
    "status" "OrderStatus" NOT NULL DEFAULT 'NEW',
    "customerId" TEXT,
    "customerName" TEXT NOT NULL,
    "customerPhone" TEXT,
    "deliveryType" TEXT NOT NULL DEFAULT 'DELIVERY',
    "street" TEXT,
    "addressNumber" TEXT,
    "complement" TEXT,
    "district" TEXT,
    "city" TEXT,
    "state" TEXT,
    "zipCode" TEXT,
    "reference" TEXT,
    "itemsTotal" DECIMAL(14,2) NOT NULL,
    "deliveryFee" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "discount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "total" DECIMAL(14,2) NOT NULL,
    "paymentMethod" TEXT NOT NULL,
    "changeFor" DECIMAL(14,2),
    "notes" TEXT,
    "saleId" TEXT,
    "cancelReason" TEXT,
    "idempotencyKey" TEXT,
    "createdById" TEXT,
    "confirmedAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_items" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "unitCode" TEXT NOT NULL,
    "factor" DECIMAL(18,6) NOT NULL,
    "quantity" DECIMAL(18,3) NOT NULL,
    "baseQuantity" DECIMAL(18,3) NOT NULL,
    "unitPrice" DECIMAL(14,2) NOT NULL,
    "total" DECIMAL(14,2) NOT NULL,

    CONSTRAINT "order_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_events" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "note" TEXT,
    "userId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "orders_saleId_key" ON "orders"("saleId");

-- CreateIndex
CREATE INDEX "orders_tenantId_status_idx" ON "orders"("tenantId", "status");

-- CreateIndex
CREATE INDEX "orders_tenantId_customerPhone_idx" ON "orders"("tenantId", "customerPhone");

-- CreateIndex
CREATE UNIQUE INDEX "orders_tenantId_number_key" ON "orders"("tenantId", "number");

-- CreateIndex
CREATE UNIQUE INDEX "orders_tenantId_idempotencyKey_key" ON "orders"("tenantId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "orders_tenantId_channel_externalRef_key" ON "orders"("tenantId", "channel", "externalRef");

-- CreateIndex
CREATE INDEX "order_events_orderId_idx" ON "order_events"("orderId");

-- AddForeignKey
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_events" ADD CONSTRAINT "order_events_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ── Dados: novas permissões da central de pedidos ──
INSERT INTO "permissions" ("key", "description") VALUES
  ('orders.view', 'Consultar a central de pedidos'),
  ('orders.manage', 'Lançar, confirmar e despachar pedidos')
ON CONFLICT ("key") DO NOTHING;

-- Perfis padrão das empresas existentes recebem as permissões (mesma regra dos perfis novos).
INSERT INTO "role_permissions" ("roleId", "permissionKey")
SELECT r."id", p.k FROM "roles" r CROSS JOIN (VALUES ('orders.view'), ('orders.manage')) AS p(k)
WHERE r."isSystem" = true AND r."key" IN ('owner', 'admin', 'manager', 'cashier', 'stockist')
ON CONFLICT DO NOTHING;
