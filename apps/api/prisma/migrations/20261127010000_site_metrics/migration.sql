-- Visitas do site e cadastros, agregados por dia (sem cookies, sem IP, sem dados pessoais).
CREATE TABLE "site_metrics" (
    "day" DATE NOT NULL,
    "kind" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "site_metrics_pkey" PRIMARY KEY ("day","kind","source","path")
);
CREATE INDEX "site_metrics_day_idx" ON "site_metrics"("day");
