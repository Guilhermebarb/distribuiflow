-- Etapa F: WhatsApp oficial, maquininha integrada (Mercado Pago Point) e pedidos do iFood.
CREATE TABLE "whatsapp_messages" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "waId" TEXT NOT NULL,
    "contactName" TEXT,
    "customerId" TEXT,
    "orderId" TEXT,
    "type" TEXT NOT NULL DEFAULT 'text',
    "body" TEXT,
    "wamid" TEXT,
    "status" TEXT NOT NULL,
    "error" TEXT,
    "readAt" TIMESTAMP(3),
    "sentById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "whatsapp_messages_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "whatsapp_messages_tenantId_wamid_key" ON "whatsapp_messages"("tenantId", "wamid");
CREATE INDEX "whatsapp_messages_tenantId_waId_createdAt_idx" ON "whatsapp_messages"("tenantId", "waId", "createdAt");

CREATE TABLE "ifood_events" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "merchantId" TEXT NOT NULL,
    "ifoodOrderId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "error" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "localOrderId" TEXT,
    "eventAt" TIMESTAMP(3) NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3),
    CONSTRAINT "ifood_events_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ifood_events_tenantId_status_idx" ON "ifood_events"("tenantId", "status");
CREATE INDEX "ifood_events_status_eventAt_idx" ON "ifood_events"("status", "eventAt");

-- Isolamento por empresa (mesma regra das demais tabelas)
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['whatsapp_messages', 'ifood_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (coalesce(current_setting(''app.tenant_id'', true), '''') = '''' OR "tenantId" = current_setting(''app.tenant_id'', true)) WITH CHECK (coalesce(current_setting(''app.tenant_id'', true), '''') = '''' OR "tenantId" = current_setting(''app.tenant_id'', true))',
      t);
  END LOOP;
END $$;
