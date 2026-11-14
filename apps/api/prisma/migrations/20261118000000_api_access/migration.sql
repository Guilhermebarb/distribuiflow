-- API aberta liberada por empresa, sob solicitação (aprovada no painel da plataforma).
ALTER TABLE "tenants" ADD COLUMN "apiAccess" TEXT NOT NULL DEFAULT 'NONE';
ALTER TABLE "tenants" ADD COLUMN "apiAccessRequestedAt" TIMESTAMP(3);
ALTER TABLE "tenants" ADD COLUMN "apiAccessNote" TEXT;
