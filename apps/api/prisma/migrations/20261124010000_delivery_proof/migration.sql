-- Comprovante de entrega: foto e assinatura de quem recebeu (arquivos privados, servidos só com login).
ALTER TABLE "delivery_stops" ADD COLUMN "proofPhotoKey" TEXT;
ALTER TABLE "delivery_stops" ADD COLUMN "signatureKey" TEXT;
