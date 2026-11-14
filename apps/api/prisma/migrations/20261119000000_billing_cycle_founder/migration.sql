-- Plano anual (10 mensalidades por 12 meses) e oferta de cliente fundador.
ALTER TABLE "subscriptions" ADD COLUMN "billingCycle" TEXT NOT NULL DEFAULT 'MONTHLY';
ALTER TABLE "subscriptions" ADD COLUMN "founderGrantedAt" TIMESTAMP(3);
ALTER TABLE "subscriptions" ADD COLUMN "founderDiscountPct" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "subscriptions" ADD COLUMN "founderChargesLeft" INTEGER NOT NULL DEFAULT 0;
