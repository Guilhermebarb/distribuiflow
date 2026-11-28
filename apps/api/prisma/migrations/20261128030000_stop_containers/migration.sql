-- Vazios que o entregador recebeu em cada entrega: [{ containerTypeId, quantity }]
ALTER TABLE "delivery_stops" ADD COLUMN "containerReturns" JSONB;
