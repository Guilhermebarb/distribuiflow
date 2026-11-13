-- Taxa de entrega por bairro e link público de acompanhamento do pedido.
ALTER TABLE "company_settings" ADD COLUMN "deliveryZones" JSONB;
ALTER TABLE "orders" ADD COLUMN "trackingToken" TEXT;
CREATE UNIQUE INDEX "orders_trackingToken_key" ON "orders"("trackingToken");
