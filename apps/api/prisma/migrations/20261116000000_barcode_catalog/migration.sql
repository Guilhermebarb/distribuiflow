-- Memória das consultas por código de barras (dados públicos de produto, compartilhados pela plataforma).
CREATE TABLE "barcode_catalog" (
    "gtin" TEXT NOT NULL,
    "found" BOOLEAN NOT NULL,
    "data" JSONB,
    "source" TEXT,
    "triedCosmos" BOOLEAN NOT NULL DEFAULT false,
    "fetchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "barcode_catalog_pkey" PRIMARY KEY ("gtin")
);
