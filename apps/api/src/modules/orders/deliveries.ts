import { Prisma } from '@prisma/client';
import { Body, Controller, Get, HttpCode, Injectable, Logger, Param, Patch, Post, Query, Res } from '@nestjs/common';
import { ContainersService } from '../returnables/containers';
import type { Response } from 'express';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuditService, SequenceService } from '../../common/audit.service';
import { Ctx, Feature, Perms, RequestContext } from '../../common/context';
import { BusinessError, Forbidden, NotFound } from '../../common/errors';
import { D, money, sum } from '../../common/money';
import { ZBody, zPositiveDecimal } from '../../common/zod';
import { PrismaService } from '../../prisma/prisma.service';
import { IfoodService } from '../integrations/ifood';
import { WhatsappService } from '../integrations/whatsapp';
import { OrdersService } from './orders.service';
import { FILE_URL_PREFIX, FilesService } from '../files/files';

/**
 * Entregas e rotas.
 *  1. Montagem: pedidos confirmados (entrega) entram numa rota com entregador e ordem de paradas; romaneio impresso.
 *  2. Saída: os pedidos vão para "Saiu para entrega" (cliente e iFood avisados).
 *  3. Na rua: o entregador registra cada parada (entregue + como recebeu, ou não entregue + motivo).
 *  4. Acerto: no caixa de quem recebe o dinheiro, cada entrega vira venda (estoque e financeiro); a diferença de
 *     dinheiro fica registrada na rota; pedidos não entregues voltam para a fila (ou são cancelados).
 */
type Ctx = Pick<RequestContext, 'tenantId' | 'userId' | 'ip' | 'permissions'>;
const OPEN_ROUTE = ['PLANNED', 'IN_PROGRESS', 'RETURNED'];
const DOOR_METHODS = ['CASH', 'PIX', 'DEBIT_CARD', 'CREDIT_CARD', 'BANK_TRANSFER'] as const;
export interface DoorPayment { method: (typeof DOOR_METHODS)[number]; amount: string; cashReceived?: string }

@Injectable()
export class DeliveriesService {
  private readonly proofLog = new Logger('Comprovantes');
  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: OrdersService,
    private readonly audit: AuditService,
    private readonly seq: SequenceService,
    private readonly ifood: IfoodService,
    private readonly whatsapp: WhatsappService,
    private readonly files: FilesService,
    private readonly containers: ContainersService,
  ) {}

  /** Pessoas da empresa que podem fazer entregas (perfil com a permissão de entregador). */
  async drivers(tenantId: string) {
    const m = await this.prisma.membership.findMany({
      where: { tenantId, active: true, user: { active: true }, role: { permissions: { some: { permissionKey: 'deliveries.driver' } } } },
      include: { user: { select: { id: true, name: true } }, role: { select: { key: true, name: true } } },
    });
    return m.map((x) => ({ id: x.user.id, name: x.user.name, role: x.role.name, isDriver: x.role.key === 'driver' })).sort((a, b) => Number(b.isDriver) - Number(a.isDriver) || a.name.localeCompare(b.name));
  }

  private async busyOrderIds(tenantId: string, exceptRouteId?: string) {
    const stops = await this.prisma.deliveryStop.findMany({ where: { tenantId, route: { status: { in: OPEN_ROUTE }, ...(exceptRouteId ? { id: { not: exceptRouteId } } : {}) } }, select: { orderId: true } });
    return new Set(stops.map((s) => s.orderId));
  }

  /** Pedidos prontos para montar rota: confirmados/em separação, para entrega, fora de outra rota. */
  async available(tenantId: string) {
    const busy = await this.busyOrderIds(tenantId);
    const rows = await this.prisma.order.findMany({
      where: { tenantId, status: { in: ['CONFIRMED', 'PREPARING'] }, deliveryType: 'DELIVERY' },
      include: { items: { select: { quantity: true, unitCode: true, description: true } } },
      orderBy: [{ district: 'asc' }, { createdAt: 'asc' }],
    });
    return rows.filter((o) => !busy.has(o.id)).map((o) => ({
      id: o.id, number: o.number, status: o.status, channel: o.channel, customerName: o.customerName, street: o.street, addressNumber: o.addressNumber,
      district: o.district, city: o.city, total: o.total, paymentMethod: o.paymentMethod, createdAt: o.createdAt, itemsCount: o.items.length,
    }));
  }

  private async validateOrders(tenantId: string, orderIds: string[], routeId?: string) {
    if (!orderIds.length) throw new BusinessError('ROUTE_EMPTY', 'Escolha pelo menos um pedido para a rota.');
    if (new Set(orderIds).size !== orderIds.length) throw new BusinessError('ROUTE_DUPLICATE', 'Pedido repetido na rota.');
    const busy = await this.busyOrderIds(tenantId, routeId);
    const orders = await this.prisma.order.findMany({ where: { tenantId, id: { in: orderIds } } });
    for (const id of orderIds) {
      const o = orders.find((x) => x.id === id);
      if (!o) throw new NotFound('Pedido');
      if (o.deliveryType !== 'DELIVERY') throw new BusinessError('ORDER_PICKUP', `Pedido #${o.number} é para retirada, não para entrega.`);
      if (!['CONFIRMED', 'PREPARING'].includes(o.status)) throw new BusinessError('ORDER_NOT_READY', `Pedido #${o.number} precisa estar confirmado (está ${o.status}).`);
      if (busy.has(o.id)) throw new BusinessError('ORDER_IN_ROUTE', `Pedido #${o.number} já está em outra rota.`);
    }
  }

  private async validateDriver(tenantId: string, driverId?: string | null) {
    if (!driverId) return;
    if (!(await this.drivers(tenantId)).some((d) => d.id === driverId)) throw new BusinessError('DRIVER_INVALID', 'Escolha um entregador da empresa (perfil Entregador ou com permissão de entregas).');
  }

  async create(ctx: Ctx, input: { driverId?: string | null; vehicle?: string | null; notes?: string | null; orderIds: string[] }) {
    await this.validateOrders(ctx.tenantId, input.orderIds);
    await this.validateDriver(ctx.tenantId, input.driverId);
    const id = await this.prisma.tx(async (tx) => {
      const number = await this.seq.next(tx, ctx.tenantId, 'delivery_route');
      const r = await tx.deliveryRoute.create({
        data: { tenantId: ctx.tenantId, number, driverId: input.driverId || null, vehicle: input.vehicle || null, notes: input.notes || null, createdById: ctx.userId, stops: { create: input.orderIds.map((orderId, i) => ({ tenantId: ctx.tenantId, orderId, sequence: i + 1 })) } },
      });
      return r.id;
    });
    await this.audit.log(ctx as any, 'delivery.route_create', 'delivery_route', id, { orders: input.orderIds.length });
    return this.get(ctx.tenantId, id);
  }

  private async route(tenantId: string, id: string) {
    const r = await this.prisma.deliveryRoute.findFirst({ where: { id, tenantId }, include: { stops: { orderBy: { sequence: 'asc' } } } });
    if (!r) throw new NotFound('Rota');
    return r;
  }

  /** Rota com paradas, dados do pedido e lista de carga (itens somados). */
  async get(tenantId: string, id: string) {
    const r = await this.route(tenantId, id);
    const orders = await this.prisma.order.findMany({ where: { tenantId, id: { in: r.stops.map((s) => s.orderId) } }, include: { items: true } });
    const byId = new Map(orders.map((o) => [o.id, o]));
    const driver = r.driverId ? await this.prisma.user.findUnique({ where: { id: r.driverId }, select: { id: true, name: true } }) : null;
    const load = new Map<string, { description: string; unitCode: string; quantity: any }>();
    for (const o of orders) for (const it of o.items) {
      const k = `${it.productId}|${it.unitCode}`;
      const cur = load.get(k);
      load.set(k, { description: it.description, unitCode: it.unitCode, quantity: D(cur?.quantity ?? 0).plus(it.quantity) });
    }
    // Vasilhames de cada entrega (troca de botijão/galão): quantos vazios o entregador deve trazer.
    const prodIds = [...new Set(orders.flatMap((o) => o.items.map((i) => i.productId)))];
    const prods = prodIds.length ? await this.prisma.product.findMany({ where: { tenantId, id: { in: prodIds } }, select: { id: true, containerTypeId: true, containerQty: true, containerSaleTypeId: true } }) : [];
    const ctypes = prods.some((p) => p.containerTypeId) ? await this.prisma.containerType.findMany({ where: { tenantId }, select: { id: true, name: true } }) : [];
    const expectedOf = async (o: { items: { productId: string; baseQuantity: any }[] } | undefined) => {
      if (!o || !ctypes.length) return [];
      const lines = o.items.map((i) => ({ product: prods.find((p) => p.id === i.productId)!, base: D(i.baseQuantity) })).filter((l) => l.product);
      const need = await this.containers.needed(this.prisma as any, tenantId, lines);
      return [...need.entries()].map(([containerTypeId, quantity]) => ({ containerTypeId, name: ctypes.find((t) => t.id === containerTypeId)?.name ?? 'Vasilhame', quantity: quantity.toString() }));
    };
    const expected = new Map<string, { containerTypeId: string; name: string; quantity: string }[]>();
    for (const s of r.stops) expected.set(s.id, await expectedOf(byId.get(s.orderId)));
    const stops = r.stops.map((s) => {
      const o = byId.get(s.orderId)!;
      return {
        containers: expected.get(s.id) ?? [], containerReturns: (s.containerReturns ?? null) as { containerTypeId: string; quantity: string }[] | null,
        id: s.id, sequence: s.sequence, status: s.status, deliveredAt: s.deliveredAt, failReason: s.failReason, payments: (s.payments ?? []) as unknown as DoorPayment[],
        onAccount: s.onAccount, receiverName: s.receiverName, latitude: s.latitude, longitude: s.longitude, notes: s.notes, settled: s.settled,
        hasPhoto: !!s.proofPhotoKey, hasSignature: !!s.signatureKey,
        order: o && {
          id: o.id, number: o.number, status: o.status, channel: o.channel, externalRef: o.externalRef, customerId: o.customerId, customerName: o.customerName, customerPhone: o.customerPhone,
          street: o.street, addressNumber: o.addressNumber, complement: o.complement, district: o.district, city: o.city, state: o.state, zipCode: o.zipCode, reference: o.reference,
          total: o.total, paymentMethod: o.paymentMethod, changeFor: o.changeFor, notes: o.notes,
          items: o.items.map((i) => ({ description: i.description, quantity: i.quantity, unitCode: i.unitCode, total: i.total })),
        },
      };
    });
    const delivered = stops.filter((s) => s.status === 'DELIVERED');
    // Vazios que o entregador deve entregar no acerto (informado na entrega; sem informação = troca completa).
    const empties = new Map<string, { containerTypeId: string; name: string; expected: number; received: number }>();
    for (const s of delivered) for (const c of s.containers) {
      const got = s.containerReturns ? Number(s.containerReturns.find((x) => x.containerTypeId === c.containerTypeId)?.quantity ?? 0) : Number(c.quantity);
      const cur = empties.get(c.containerTypeId) ?? { containerTypeId: c.containerTypeId, name: c.name, expected: 0, received: 0 };
      cur.expected += Number(c.quantity); cur.received += got;
      empties.set(c.containerTypeId, cur);
    }
    return {
      empties: [...empties.values()],
      id: r.id, number: r.number, status: r.status, driver, vehicle: r.vehicle, notes: r.notes, createdAt: r.createdAt, startedAt: r.startedAt, finishedAt: r.finishedAt, settledAt: r.settledAt,
      cashExpected: r.cashExpected, cashReceived: r.cashReceived, cashDifference: r.cashDifference,
      totals: {
        stops: stops.length, delivered: delivered.length, failed: stops.filter((s) => s.status === 'FAILED').length, pending: stops.filter((s) => s.status === 'PENDING').length,
        value: money(sum(stops.map((s) => D(s.order?.total ?? 0)))),
        cash: this.cashOf(delivered),
      },
      load: [...load.values()].sort((a, b) => a.description.localeCompare(b.description)),
      stops,
    };
  }

  private cashOf(stops: { payments: DoorPayment[] | unknown }[]) {
    return money(sum(stops.flatMap((s) => ((s.payments ?? []) as DoorPayment[]).filter((p) => p.method === 'CASH').map((p) => D(p.amount)))));
  }

  async list(tenantId: string, q: { status?: string }) {
    const rows = await this.prisma.deliveryRoute.findMany({
      where: { tenantId, ...(q.status === 'open' ? { status: { in: OPEN_ROUTE } } : q.status ? { status: q.status } : {}) },
      include: { stops: { select: { status: true } } }, orderBy: { number: 'desc' }, take: 100,
    });
    const users = await this.prisma.user.findMany({ where: { id: { in: rows.map((r) => r.driverId).filter(Boolean) as string[] } }, select: { id: true, name: true } });
    return rows.map((r) => ({
      id: r.id, number: r.number, status: r.status, driver: users.find((u) => u.id === r.driverId) ?? null, vehicle: r.vehicle, createdAt: r.createdAt, startedAt: r.startedAt, settledAt: r.settledAt,
      cashDifference: r.cashDifference, stops: r.stops.length, delivered: r.stops.filter((s) => s.status === 'DELIVERED').length, failed: r.stops.filter((s) => s.status === 'FAILED').length,
    }));
  }

  async update(ctx: Ctx, id: string, input: { driverId?: string | null; vehicle?: string | null; notes?: string | null; orderIds?: string[] }) {
    const r = await this.route(ctx.tenantId, id);
    if (input.orderIds && r.status !== 'PLANNED') throw new BusinessError('ROUTE_STARTED', 'A rota já saiu: não dá para mudar os pedidos.');
    if (['SETTLED', 'CANCELLED'].includes(r.status)) throw new BusinessError('ROUTE_CLOSED', 'Rota encerrada.');
    if (input.orderIds) await this.validateOrders(ctx.tenantId, input.orderIds, id);
    if (input.driverId !== undefined) await this.validateDriver(ctx.tenantId, input.driverId);
    await this.prisma.tx(async (tx) => {
      await tx.deliveryRoute.update({ where: { id }, data: { ...(input.driverId !== undefined ? { driverId: input.driverId || null } : {}), ...(input.vehicle !== undefined ? { vehicle: input.vehicle || null } : {}), ...(input.notes !== undefined ? { notes: input.notes || null } : {}) } });
      if (input.orderIds) {
        await tx.deliveryStop.deleteMany({ where: { routeId: id, tenantId: ctx.tenantId } });
        await tx.deliveryStop.createMany({ data: input.orderIds.map((orderId, i) => ({ tenantId: ctx.tenantId, routeId: id, orderId, sequence: i + 1 })) });
      }
    });
    return this.get(ctx.tenantId, id);
  }

  /** Chamado depois de mudar o status do pedido: iFood e aviso ao cliente (nunca falham a operação). */
  private async notify(ctx: Ctx, orderId: string, status: 'OUT_FOR_DELIVERY' | 'CANCELLED' | 'DELIVERED') {
    if (status !== 'DELIVERED') await this.ifood.onLocalStatus(ctx.tenantId, orderId, status);
    await this.whatsapp.autoNotify(ctx, orderId);
  }

  /** Saída: todos os pedidos vão para "Saiu para entrega". */
  async start(ctx: Ctx, id: string) {
    const r = await this.route(ctx.tenantId, id);
    if (r.status !== 'PLANNED') throw new BusinessError('ROUTE_STARTED', 'A rota já saiu.');
    if (!r.driverId) throw new BusinessError('DRIVER_REQUIRED', 'Escolha o entregador antes de dar saída.');
    if (!r.stops.length) throw new BusinessError('ROUTE_EMPTY', 'Rota sem pedidos.');
    const orders = await this.prisma.order.findMany({ where: { tenantId: ctx.tenantId, id: { in: r.stops.map((s) => s.orderId) } } });
    const notReady = orders.find((o) => !['CONFIRMED', 'PREPARING'].includes(o.status));
    if (notReady) throw new BusinessError('ORDER_NOT_READY', `Pedido #${notReady.number} não está mais confirmado (${notReady.status}). Tire-o da rota.`);
    for (const s of r.stops) {
      await this.orders.advance(ctx, s.orderId, 'OUT_FOR_DELIVERY', `Rota #${r.number}`);
      await this.notify(ctx, s.orderId, 'OUT_FOR_DELIVERY');
    }
    await this.prisma.deliveryRoute.update({ where: { id }, data: { status: 'IN_PROGRESS', startedAt: new Date() } });
    await this.audit.log(ctx as any, 'delivery.route_start', 'delivery_route', id, { stops: r.stops.length });
    return this.get(ctx.tenantId, id);
  }

  async cancel(ctx: Ctx, id: string) {
    const r = await this.route(ctx.tenantId, id);
    if (['SETTLED', 'CANCELLED'].includes(r.status)) throw new BusinessError('ROUTE_CLOSED', 'Rota encerrada.');
    if (r.stops.some((s) => s.status === 'DELIVERED')) throw new BusinessError('ROUTE_HAS_DELIVERIES', 'Há entregas registradas: faça o acerto da rota.');
    if (r.status !== 'PLANNED') {
      for (const s of r.stops) {
        const o = await this.prisma.order.findFirst({ where: { id: s.orderId, tenantId: ctx.tenantId } });
        if (o?.status === 'OUT_FOR_DELIVERY') await this.orders.returnToQueue(ctx, s.orderId, `Rota #${r.number} cancelada`);
      }
    }
    await this.prisma.deliveryRoute.update({ where: { id }, data: { status: 'CANCELLED' } });
    await this.audit.log(ctx as any, 'delivery.route_cancel', 'delivery_route', id, {});
    return this.get(ctx.tenantId, id);
  }

  // ---------- Entregador ----------

  /** Rotas do entregador logado (na rua ou aguardando saída). */
  async mine(ctx: Ctx) {
    const rows = await this.prisma.deliveryRoute.findMany({ where: { tenantId: ctx.tenantId, driverId: ctx.userId, status: { in: ['PLANNED', 'IN_PROGRESS', 'RETURNED'] } }, orderBy: { number: 'asc' } });
    return Promise.all(rows.map((r) => this.get(ctx.tenantId, r.id)));
  }

  private async stopFor(ctx: Ctx, stopId: string) {
    const s = await this.prisma.deliveryStop.findFirst({ where: { id: stopId, tenantId: ctx.tenantId }, include: { route: true } });
    if (!s) throw new NotFound('Parada');
    if (s.route.driverId !== ctx.userId && !ctx.permissions.has('deliveries.manage')) throw new Forbidden('Esta entrega é de outro entregador.');
    if (!['IN_PROGRESS', 'RETURNED'].includes(s.route.status)) throw new BusinessError('ROUTE_NOT_STARTED', s.route.status === 'PLANNED' ? 'A rota ainda não saiu.' : 'Rota encerrada.');
    if (s.settled) throw new BusinessError('STOP_SETTLED', 'Entrega já acertada no caixa.');
    return s;
  }

  private async refreshRoute(routeId: string) {
    const stops = await this.prisma.deliveryStop.findMany({ where: { routeId }, select: { status: true } });
    const done = stops.every((s) => s.status !== 'PENDING');
    await this.prisma.deliveryRoute.update({ where: { id: routeId }, data: done ? { status: 'RETURNED', finishedAt: new Date() } : { status: 'IN_PROGRESS', finishedAt: null } });
  }

  /** Entregue: registra como o cliente pagou (a venda nasce no acerto). */
  async deliverStop(ctx: Ctx, stopId: string, input: { containerReturns?: { containerTypeId: string; quantity: string }[] | null; payments: DoorPayment[]; onAccount?: boolean; receiverName?: string | null; latitude?: number | null; longitude?: number | null; notes?: string | null; photo?: string | null; signature?: string | null }) {
    const s = await this.stopFor(ctx, stopId);
    const o = await this.prisma.order.findFirstOrThrow({ where: { id: s.orderId, tenantId: ctx.tenantId } });
    const appPaid = o.paymentMethod === 'PAID_IN_APP';
    const payments = appPaid ? [] : input.payments;
    for (const p of payments) {
      if (D(p.amount).lte(0)) throw new BusinessError('INVALID_AMOUNT', 'Valor de pagamento deve ser maior que zero.');
      if (p.method === 'CASH' && p.cashReceived && D(p.cashReceived).lt(p.amount)) throw new BusinessError('CASH_RECEIVED_LOW', 'Valor recebido em dinheiro menor que o valor pago.');
    }
    const paid = money(sum(payments.map((p) => D(p.amount))));
    if (input.onAccount) {
      if (!o.customerId) throw new BusinessError('CUSTOMER_REQUIRED', 'Pedido sem cliente cadastrado não pode ficar a prazo.');
      if (paid.gte(o.total)) throw new BusinessError('ON_ACCOUNT_NOTHING', 'Nada a lançar a prazo: o valor já foi pago.');
    } else if (!appPaid && !paid.equals(o.total)) {
      throw new BusinessError('PAYMENT_TOTAL', `Os pagamentos (${paid.toFixed(2)}) precisam somar o total do pedido (${D(o.total).toFixed(2)}).`);
    }
    // Vazios recebidos (gás/água): só os tipos que este pedido leva; faltando vazio, o cliente precisa estar no pedido
    // (o saldo de cascos fica com ele no acerto).
    let containerReturns: { containerTypeId: string; quantity: string }[] | null = null;
    if (input.containerReturns?.length) {
      const items = await this.prisma.orderItem.findMany({ where: { tenantId: ctx.tenantId, orderId: o.id }, select: { productId: true, baseQuantity: true } });
      const prods = await this.prisma.product.findMany({ where: { tenantId: ctx.tenantId, id: { in: items.map((i) => i.productId) } }, select: { id: true, containerTypeId: true, containerQty: true, containerSaleTypeId: true } });
      const need = await this.containers.needed(this.prisma as any, ctx.tenantId, items.map((i) => ({ product: prods.find((p) => p.id === i.productId)!, base: D(i.baseQuantity) })).filter((l) => l.product));
      containerReturns = [];
      for (const r of input.containerReturns) {
        if (!need.has(r.containerTypeId)) throw new BusinessError('INVALID_CONTAINER', 'Este pedido não leva esse vasilhame.');
        const q = D(r.quantity);
        if (q.isNegative()) throw new BusinessError('INVALID_QTY', 'Quantidade de vazios inválida.');
        if (q.lt(need.get(r.containerTypeId)!) && !o.customerId) throw new BusinessError('CUSTOMER_REQUIRED', 'Faltou vazio e o pedido não tem cliente cadastrado: receba todos os vazios ou cadastre o cliente no pedido.');
        containerReturns.push({ containerTypeId: r.containerTypeId, quantity: q.toString() });
      }
    }
    // Comprovante (opcional): foto e assinatura ficam como arquivos privados da empresa.
    if (input.photo) this.files.checkImage(input.photo);
    if (input.signature) this.files.checkImage(input.signature);
    const photo = input.photo ? await this.files.saveImage(ctx.tenantId, ctx.userId, input.photo, 'DELIVERY_PROOF') : null;
    let signature: { key: string } | null = null;
    try {
      signature = input.signature ? await this.files.saveImage(ctx.tenantId, ctx.userId, input.signature, 'DELIVERY_SIGNATURE') : null;
      await this.prisma.deliveryStop.update({
        where: { id: s.id },
        data: {
          status: 'DELIVERED', deliveredAt: new Date(), failReason: null, payments: payments.map((p) => ({ method: p.method, amount: money(p.amount).toFixed(2), ...(p.method === 'CASH' && p.cashReceived ? { cashReceived: money(p.cashReceived).toFixed(2) } : {}) })) as any,
          onAccount: !!input.onAccount, containerReturns: (containerReturns ?? Prisma.DbNull) as any, receiverName: input.receiverName?.trim() || null, latitude: input.latitude ?? null, longitude: input.longitude ?? null, notes: input.notes?.trim() || null,
          proofPhotoKey: photo?.key ?? null, signatureKey: signature?.key ?? null,
        },
      });
    } catch (e) {
      // Não deixa arquivo solto se a entrega não foi registrada; o comprovante anterior continua valendo.
      await this.removeProof(ctx.tenantId, { proofPhotoKey: photo?.key ?? null, signatureKey: signature?.key ?? null }).catch(() => undefined);
      throw e;
    }
    // Só depois de gravar a parada apaga o comprovante anterior (se houver).
    await this.removeProof(ctx.tenantId, s).catch(() => undefined);
    await this.refreshRoute(s.routeId);
    await this.prisma.orderEvent.create({ data: { tenantId: ctx.tenantId, orderId: o.id, status: 'NOTE', userId: ctx.userId, note: `Entregue${input.receiverName ? ` a ${input.receiverName.trim()}` : ''} (rota #${s.route.number}) — aguardando acerto` } });
    return this.get(ctx.tenantId, s.routeId);
  }

  async failStop(ctx: Ctx, stopId: string, reason: string) {
    const s = await this.stopFor(ctx, stopId);
    await this.prisma.deliveryStop.update({ where: { id: s.id }, data: { status: 'FAILED', failReason: reason.trim(), payments: [] as any, onAccount: false, deliveredAt: new Date(), proofPhotoKey: null, signatureKey: null } });
    await this.removeProof(ctx.tenantId, s);
    await this.refreshRoute(s.routeId);
    await this.prisma.orderEvent.create({ data: { tenantId: ctx.tenantId, orderId: s.orderId, status: 'NOTE', userId: ctx.userId, note: `Não entregue (rota #${s.route.number}): ${reason.trim()}` } });
    return this.get(ctx.tenantId, s.routeId);
  }

  /** Desfaz o registro de uma parada (engano do entregador), antes do acerto. */
  async reopenStop(ctx: Ctx, stopId: string) {
    const s = await this.stopFor(ctx, stopId);
    await this.prisma.deliveryStop.update({ where: { id: s.id }, data: { status: 'PENDING', failReason: null, payments: [] as any, onAccount: false, deliveredAt: null, receiverName: null, proofPhotoKey: null, signatureKey: null } });
    await this.removeProof(ctx.tenantId, s).catch(() => undefined);
    await this.refreshRoute(s.routeId);
    return this.get(ctx.tenantId, s.routeId);
  }

  /** Apaga arquivos do comprovante (idempotente: arquivo já apagado é ignorado). */
  private async removeProof(tenantId: string, s: { proofPhotoKey: string | null; signatureKey: string | null }) {
    for (const key of [s.proofPhotoKey, s.signatureKey]) if (key) await this.files.removeByUrl(tenantId, `${FILE_URL_PREFIX}${key}`).catch((e) => this.proofLog.warn(`Falha ao apagar comprovante ${key}: ${e?.message ?? e}`));
  }

  /** Foto ou assinatura do comprovante (só para quem gerencia entregas ou o próprio entregador da rota). */
  async proof(ctx: Ctx, stopId: string, kind: 'photo' | 'signature') {
    const s = await this.prisma.deliveryStop.findFirst({ where: { id: stopId, tenantId: ctx.tenantId }, include: { route: { select: { driverId: true } } } });
    if (!s) throw new NotFound('Parada');
    if (s.route.driverId !== ctx.userId && !ctx.permissions.has('deliveries.manage')) throw new Forbidden('Esta entrega é de outro entregador.');
    const key = kind === 'photo' ? s.proofPhotoKey : s.signatureKey;
    const f = key ? await this.files.readPrivate(ctx.tenantId, key) : null;
    if (!f) throw new NotFound(kind === 'photo' ? 'Foto da entrega' : 'Assinatura');
    return f;
  }

  // ---------- Acerto ----------

  /**
   * Acerto da rota no caixa de quem recebe o dinheiro: cada entrega vira venda (mesmas regras do PDV), não
   * entregues voltam para a fila (ou são canceladas) e a diferença de dinheiro fica registrada.
   * Idempotente por parada: se uma venda falhar, as anteriores ficam acertadas e dá para tentar de novo.
   */
  async settle(ctx: Ctx, id: string, input: { cashReceived: string; failed: 'requeue' | 'cancel' }) {
    const r = await this.route(ctx.tenantId, id);
    if (r.status === 'SETTLED') return this.get(ctx.tenantId, id);
    if (r.status !== 'RETURNED') throw new BusinessError('ROUTE_NOT_RETURNED', r.status === 'IN_PROGRESS' ? 'Ainda há entregas pendentes: o entregador precisa registrar todas as paradas.' : 'A rota ainda não saiu.');
    if (!ctx.permissions.has('sales.create')) throw new Forbidden('O acerto gera vendas: requer a permissão "Registrar vendas no PDV".');
    for (const s of r.stops.filter((x) => !x.settled)) {
      const o = await this.prisma.order.findFirstOrThrow({ where: { id: s.orderId, tenantId: ctx.tenantId } });
      try {
        if (s.status === 'DELIVERED') {
          const payments = ((s.payments ?? []) as unknown as DoorPayment[]).map((p) => ({ method: p.method, amount: p.amount, ...(p.cashReceived ? { cashReceived: p.cashReceived } : {}) }));
          const cust = o.customerId ? await this.prisma.customer.findFirst({ where: { id: o.customerId, tenantId: ctx.tenantId }, select: { paymentTermsDays: true } }) : null;
          const firstDue = cust?.paymentTermsDays ?? 30;
          const containerReturns = (s.containerReturns ?? undefined) as { containerTypeId: string; quantity: string }[] | undefined;
          await this.orders.deliver(ctx, o.id, { payments, onAccount: s.onAccount ? { installments: 1, firstDueDays: firstDue, intervalDays: 30 } : undefined, containerReturns });
          await this.notify(ctx, o.id, 'DELIVERED');
        } else if (s.status === 'FAILED') {
          if (o.status === 'OUT_FOR_DELIVERY') {
            if (input.failed === 'cancel') {
              await this.orders.cancel(ctx, o.id, `Não entregue (rota #${r.number}): ${s.failReason ?? ''}`.trim());
              await this.notify(ctx, o.id, 'CANCELLED');
            } else {
              await this.orders.returnToQueue(ctx, o.id, `Volta para a fila: não entregue na rota #${r.number} (${s.failReason ?? 'sem motivo'})`);
            }
          }
        }
      } catch (e: any) {
        throw new BusinessError(e?.response?.code ?? 'SETTLE_FAILED', `Pedido #${o.number}: ${e?.response?.message ?? e?.message}`);
      }
      await this.prisma.deliveryStop.update({ where: { id: s.id }, data: { settled: true } });
    }
    const fresh = await this.route(ctx.tenantId, id);
    const expected = this.cashOf(fresh.stops.filter((s) => s.status === 'DELIVERED') as any);
    const received = money(input.cashReceived);
    await this.prisma.deliveryRoute.update({ where: { id }, data: { status: 'SETTLED', settledAt: new Date(), settledById: ctx.userId, cashExpected: expected, cashReceived: received, cashDifference: received.minus(expected) } });
    await this.audit.log(ctx as any, 'delivery.route_settle', 'delivery_route', id, { expected: expected.toString(), received: received.toString() });
    return this.get(ctx.tenantId, id);
  }
}

const routeSchema = z.object({
  driverId: z.string().max(64).nullish(),
  vehicle: z.string().trim().max(60).nullish(),
  notes: z.string().trim().max(500).nullish(),
  orderIds: z.array(z.string().max(64)).min(1).max(80),
});
const updateSchema = routeSchema.partial();
const paymentSchema = z.object({ method: z.enum(DOOR_METHODS), amount: zPositiveDecimal, cashReceived: zPositiveDecimal.optional() });
const deliverSchema = z.object({
  containerReturns: z.array(z.object({ containerTypeId: z.string().max(64), quantity: z.string().regex(/^\d+(\.\d{1,3})?$/, 'Quantidade inválida') })).max(10).nullish(),
  payments: z.array(paymentSchema).max(5).default([]),
  onAccount: z.boolean().optional(),
  receiverName: z.string().trim().max(100).nullish(),
  latitude: z.number().min(-90).max(90).nullish(),
  longitude: z.number().min(-180).max(180).nullish(),
  notes: z.string().trim().max(300).nullish(),
  /** Imagens em base64 (data URL), já reduzidas no celular. */
  photo: z.string().max(3_500_000).nullish(),
  signature: z.string().max(1_000_000).nullish(),
});
const failSchema = z.object({ reason: z.string().trim().min(3, 'Informe o motivo').max(200) });
const settleSchema = z.object({ cashReceived: z.string().regex(/^\d+(\.\d{1,2})?$/, 'Valor inválido'), failed: z.enum(['requeue', 'cancel']).default('requeue') });

@ApiTags('Entregas')
@Controller('deliveries')
export class DeliveriesController {
  constructor(private readonly deliveries: DeliveriesService) {}

  @Get('drivers')
  @Perms('deliveries.manage')
  drivers(@Ctx() ctx: RequestContext) {
    return this.deliveries.drivers(ctx.tenantId);
  }

  @Get('available')
  @Perms('deliveries.manage')
  available(@Ctx() ctx: RequestContext) {
    return this.deliveries.available(ctx.tenantId);
  }

  @Get('routes')
  @Perms('deliveries.manage')
  list(@Ctx() ctx: RequestContext, @Query('status') status?: string) {
    return this.deliveries.list(ctx.tenantId, { status });
  }

  @Post('routes')
  @Perms('deliveries.manage')
  @Feature('deliveries')
  @ZBody(routeSchema)
  create(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof routeSchema>) {
    return this.deliveries.create(ctx, body);
  }

  @Get('routes/:id')
  @Perms('deliveries.manage')
  get(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    return this.deliveries.get(ctx.tenantId, id);
  }

  @Patch('routes/:id')
  @Perms('deliveries.manage')
  @Feature('deliveries')
  @ZBody(updateSchema)
  update(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: z.infer<typeof updateSchema>) {
    return this.deliveries.update(ctx, id, body);
  }

  @Post('routes/:id/start')
  @HttpCode(200)
  @Perms('deliveries.manage')
  @Feature('deliveries')
  start(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    return this.deliveries.start(ctx, id);
  }

  @Post('routes/:id/cancel')
  @HttpCode(200)
  @Perms('deliveries.manage')
  cancel(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    return this.deliveries.cancel(ctx, id);
  }

  @Post('routes/:id/settle')
  @HttpCode(200)
  @Perms('deliveries.manage')
  @ZBody(settleSchema)
  settle(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: z.infer<typeof settleSchema>) {
    return this.deliveries.settle(ctx, id, body);
  }

  // Entregador (ou quem gerencia entregas)

  @Get('mine')
  @Perms('deliveries.driver')
  mine(@Ctx() ctx: RequestContext) {
    return this.deliveries.mine(ctx);
  }

  @Post('stops/:id/deliver')
  @HttpCode(200)
  @Perms('deliveries.driver')
  @ZBody(deliverSchema)
  deliver(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: z.infer<typeof deliverSchema>) {
    return this.deliveries.deliverStop(ctx, id, body as any);
  }

  @Get('stops/:id/proof/:kind')
  async proof(@Ctx() ctx: RequestContext, @Param('id') id: string, @Param('kind') kind: string, @Res() res: Response) {
    if (kind !== 'photo' && kind !== 'signature') throw new NotFound('Comprovante');
    const f = await this.deliveries.proof(ctx, id, kind);
    res.setHeader('Content-Type', f.mime);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'");
    res.send(f.body);
  }

  @Post('stops/:id/fail')
  @HttpCode(200)
  @Perms('deliveries.driver')
  @ZBody(failSchema)
  fail(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: z.infer<typeof failSchema>) {
    return this.deliveries.failStop(ctx, id, body.reason);
  }

  @Post('stops/:id/reopen')
  @HttpCode(200)
  @Perms('deliveries.driver')
  reopen(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    return this.deliveries.reopenStop(ctx, id);
  }
}
