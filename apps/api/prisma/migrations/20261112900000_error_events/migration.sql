CREATE TABLE "error_events" (
    "id" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 1,
    "lastErrorId" TEXT,
    "lastTenantId" TEXT,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "notifiedAt" TIMESTAMP(3),
    "resolvedAt" TIMESTAMP(3),
    CONSTRAINT "error_events_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "error_events_fingerprint_key" ON "error_events"("fingerprint");
CREATE INDEX "error_events_lastSeenAt_idx" ON "error_events"("lastSeenAt");
