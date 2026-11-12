-- CreateEnum
CREATE TYPE "StatementLineStatus" AS ENUM ('UNMATCHED', 'MATCHED', 'IGNORED');

-- CreateTable
CREATE TABLE "bank_statement_imports" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "financialAccountId" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "bankId" TEXT,
    "accountRef" TEXT,
    "periodStart" TIMESTAMP(3),
    "periodEnd" TIMESTAMP(3),
    "ledgerBalance" DECIMAL(14,2),
    "ledgerBalanceAt" TIMESTAMP(3),
    "linesTotal" INTEGER NOT NULL DEFAULT 0,
    "linesImported" INTEGER NOT NULL DEFAULT 0,
    "linesDuplicated" INTEGER NOT NULL DEFAULT 0,
    "linesAutoMatched" INTEGER NOT NULL DEFAULT 0,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "bank_statement_imports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bank_statement_lines" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "importId" TEXT NOT NULL,
    "financialAccountId" TEXT NOT NULL,
    "fitId" TEXT NOT NULL,
    "postedAt" TIMESTAMP(3) NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "description" TEXT NOT NULL,
    "trnType" TEXT,
    "status" "StatementLineStatus" NOT NULL DEFAULT 'UNMATCHED',
    "bankMovementId" TEXT,
    "matchMode" TEXT,
    "ignoreReason" TEXT,
    "matchedById" TEXT,
    "matchedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "bank_statement_lines_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "bank_statement_imports_tenantId_financialAccountId_idx" ON "bank_statement_imports"("tenantId", "financialAccountId");

-- CreateIndex
CREATE UNIQUE INDEX "bank_statement_lines_bankMovementId_key" ON "bank_statement_lines"("bankMovementId");

-- CreateIndex
CREATE INDEX "bank_statement_lines_tenantId_financialAccountId_status_idx" ON "bank_statement_lines"("tenantId", "financialAccountId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "bank_statement_lines_financialAccountId_fitId_key" ON "bank_statement_lines"("financialAccountId", "fitId");

-- AddForeignKey
ALTER TABLE "bank_statement_lines" ADD CONSTRAINT "bank_statement_lines_importId_fkey" FOREIGN KEY ("importId") REFERENCES "bank_statement_imports"("id") ON DELETE CASCADE ON UPDATE CASCADE;
