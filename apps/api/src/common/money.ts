import { Prisma } from '@prisma/client';

export type Dec = Prisma.Decimal;
export type DecValue = Prisma.Decimal.Value;

export const D = (v: DecValue | null | undefined): Dec => new Prisma.Decimal(v ?? 0);
export const ZERO = new Prisma.Decimal(0);

/** Arredonda valor monetário para 2 casas (meio para cima). */
export const money = (v: DecValue): Dec => D(v).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
/** Arredonda custo unitário para 4 casas. */
export const unitCost = (v: DecValue): Dec => D(v).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);

export const sum = (values: DecValue[]): Dec => values.reduce<Dec>((acc, v) => acc.plus(D(v)), ZERO);

/** Divide um total em N parcelas com centavos de diferença na última. */
export function splitInstallments(total: DecValue, count: number): Dec[] {
  const t = money(total);
  const base = t.dividedBy(count).toDecimalPlaces(2, Prisma.Decimal.ROUND_DOWN);
  const parts = Array.from({ length: count }, () => base);
  parts[count - 1] = t.minus(base.times(count - 1));
  return parts;
}

export const toNum = (v: DecValue | null | undefined): number => D(v).toNumber();
