-- Métricas de acesso da API agregadas por hora (sem dados pessoais: só método, rota normalizada, contagens e tempos).
CREATE TABLE "request_metrics" (
    "hour" TIMESTAMP(3) NOT NULL,
    "requests" INTEGER NOT NULL DEFAULT 0,
    "errors4xx" INTEGER NOT NULL DEFAULT 0,
    "errors5xx" INTEGER NOT NULL DEFAULT 0,
    "totalMs" BIGINT NOT NULL DEFAULT 0,
    "maxMs" INTEGER NOT NULL DEFAULT 0,
    "buckets" INTEGER[] NOT NULL DEFAULT ARRAY[0,0,0,0,0,0,0,0]::INTEGER[],
    CONSTRAINT "request_metrics_pkey" PRIMARY KEY ("hour")
);

CREATE TABLE "request_route_metrics" (
    "hour" TIMESTAMP(3) NOT NULL,
    "method" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    "totalMs" BIGINT NOT NULL DEFAULT 0,
    "maxMs" INTEGER NOT NULL DEFAULT 0,
    "slow" INTEGER NOT NULL DEFAULT 0,
    "errors" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "request_route_metrics_pkey" PRIMARY KEY ("hour","method","path")
);
CREATE INDEX "request_route_metrics_hour_idx" ON "request_route_metrics"("hour");
