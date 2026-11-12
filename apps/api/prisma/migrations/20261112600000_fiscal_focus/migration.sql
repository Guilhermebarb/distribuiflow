ALTER TABLE "fiscal_settings" ADD COLUMN "rules" JSONB;
ALTER TABLE "fiscal_documents" ADD COLUMN "xmlUrl" TEXT;
ALTER TABLE "fiscal_documents" ADD COLUMN "danfeUrl" TEXT;
ALTER TABLE "fiscal_documents" ADD COLUMN "lastMessage" TEXT;
