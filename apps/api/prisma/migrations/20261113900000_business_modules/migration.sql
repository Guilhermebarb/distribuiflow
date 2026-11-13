-- Módulos do negócio (adaptam menu e atalhos). Vazio = tudo ligado (empresas existentes).
ALTER TABLE "company_settings" ADD COLUMN "modules" JSONB;
