-- Mensagens automáticas do período de teste (boas-vindas, lembrete, fim do teste, sumiu).
-- Fica na tabela "tenants" (sem tenantId, fora do RLS): só a rotina da plataforma lê e grava.
ALTER TABLE "tenants" ADD COLUMN "lifecycleSent" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
