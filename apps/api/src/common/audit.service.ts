import { Global, Injectable, Module } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService, Tx } from '../prisma/prisma.service';
import { RequestContext } from './context';
import { enqueueWebhooks } from '../modules/integrations/webhook-outbox';

const SENSITIVE = /(password|senha|token|secret|mfa|card|cvv)/i;

function scrub(data: unknown): unknown {
  if (data === null || typeof data !== 'object') return data;
  if (Array.isArray(data)) return data.map(scrub);
  return Object.fromEntries(
    Object.entries(data as Record<string, unknown>).map(([k, v]) => [k, SENSITIVE.test(k) ? '[omitido]' : scrub(v)]),
  );
}

@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  async log(
    ctx: (Pick<RequestContext, 'tenantId' | 'userId' | 'ip'> & { apiKeyId?: string }) | null,
    action: string,
    entity: string,
    entityId?: string | null,
    data?: unknown,
    tx?: Tx,
  ) {
    const db = tx ?? this.prisma;
    // Ação feita por integração: fica marcada na auditoria com a chave usada.
    if (ctx?.apiKeyId) data = { ...((data && typeof data === 'object' && !Array.isArray(data)) ? data : data === undefined ? {} : { value: data }), viaApiKey: ctx.apiKeyId };
    await db.auditLog.create({
      data: {
        tenantId: ctx?.tenantId || null,
        userId: ctx?.userId ?? null,
        ip: ctx?.ip ?? null,
        action,
        entity,
        entityId: entityId ?? null,
        data: data === undefined ? undefined : (JSON.parse(JSON.stringify(scrub(data))) as Prisma.InputJsonValue),
      },
    });
    if (ctx?.tenantId) await enqueueWebhooks(db, ctx.tenantId, action, entity, entityId ?? null, data === undefined ? undefined : scrub(data));
  }
}

@Injectable()
export class SequenceService {
  /** Numeração sequencial por empresa, atômica (INSERT … ON CONFLICT … RETURNING). */
  async next(tx: Tx, tenantId: string, key: string): Promise<number> {
    const rows = await tx.$queryRaw<{ value: number }[]>`
      INSERT INTO document_sequences ("tenantId", "key", "value") VALUES (${tenantId}, ${key}, 1)
      ON CONFLICT ("tenantId", "key") DO UPDATE SET "value" = document_sequences."value" + 1
      RETURNING "value"`;
    return Number(rows[0].value);
  }
}

@Global()
@Module({ providers: [AuditService, SequenceService], exports: [AuditService, SequenceService] })
export class CommonModule {}
