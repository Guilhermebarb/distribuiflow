import { randomBytes } from 'node:crypto';
import type { WebhookEvent } from '@distribuiflow/shared';
import type { PrismaService, Tx } from '../../prisma/prisma.service';

/** Ação registrada na auditoria → evento de webhook. */
const DIRECT: Record<string, WebhookEvent> = {
  'sale.complete': 'sale.completed',
  'sale.cancel': 'sale.cancelled',
  'sale.return': 'sale.returned',
  'order.create': 'order.created',
  'order.edit': 'order.updated',
  'order.cancel': 'order.cancelled',
  'order.deliver': 'order.delivered',
  'product.create': 'product.created',
  'product.update': 'product.updated',
  'product.unit_add': 'product.updated',
  'product.image': 'product.updated',
  'product.image_removed': 'product.updated',
  'product.kit': 'product.updated',
  'product.delete': 'product.deleted',
  'customer.create': 'customer.created',
  'customer.update': 'customer.updated',
  'purchase.receive': 'purchase.received',
  'stock.adjust': 'stock.adjusted',
  'fiscal.issue': 'fiscal.issued',
};
const IGNORED_ORDER = new Set(['requeue']);

export function webhookEventFor(action: string): { event: WebhookEvent; status?: string } | null {
  if (DIRECT[action]) return { event: DIRECT[action] };
  // Mudança de situação do pedido: order.confirmed, order.dispatched…
  if (action.startsWith('order.')) {
    const suffix = action.slice(6);
    if (!IGNORED_ORDER.has(suffix) && /^[a-z_]+$/.test(suffix)) return { event: 'order.status_changed', status: suffix.toUpperCase() };
  }
  return null;
}

/** Campos curtos repassados no evento (o restante o sistema do cliente busca pela API). */
const SUMMARY = ['number', 'status', 'channel', 'total', 'sku', 'reason'];

type Cached = { at: number; endpoints: { id: string; events: string[] }[] };
const cache = new Map<string, Cached>();
const TTL = 30_000;

export function invalidateWebhookCache(tenantId: string) {
  cache.delete(tenantId);
}

/**
 * Grava os envios na fila, na mesma transação da ação (se a ação for desfeita, o evento também some).
 * Chamado pela auditoria; empresas sem webhook custam só uma consulta a cada 30 s.
 */
export async function enqueueWebhooks(db: Tx | PrismaService, tenantId: string, action: string, entity: string, entityId: string | null, data: unknown) {
  const mapped = webhookEventFor(action);
  if (!mapped || !tenantId) return;
  let hit = cache.get(tenantId);
  if (!hit || Date.now() - hit.at > TTL) {
    const endpoints = await db.webhookEndpoint.findMany({ where: { tenantId, active: true }, select: { id: true, events: true } });
    hit = { at: Date.now(), endpoints };
    cache.set(tenantId, hit);
  }
  const targets = hit.endpoints.filter((e) => e.events.includes(mapped.event));
  if (!targets.length) return;
  const summary: Record<string, unknown> = {};
  if (data && typeof data === 'object') {
    for (const k of SUMMARY) if ((data as any)[k] !== undefined && typeof (data as any)[k] !== 'object') summary[k] = (data as any)[k];
  }
  if (mapped.status) summary.status = mapped.status;
  const eventId = `evt_${randomBytes(12).toString('hex')}`;
  const payload = { id: eventId, type: mapped.event, createdAt: new Date().toISOString(), data: { object: entity, id: entityId, ...summary } };
  await db.webhookDelivery.createMany({ data: targets.map((e) => ({ tenantId, endpointId: e.id, eventId, event: mapped.event, payload })) });
}
