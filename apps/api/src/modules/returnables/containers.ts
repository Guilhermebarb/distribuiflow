import { Body, Controller, Get, Injectable, Param, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service';
import { Ctx, Perms, RequestContext } from '../../common/context';
import { BusinessError, NotFound } from '../../common/errors';
import { D, Dec, money, ZERO } from '../../common/money';
import { ZBody } from '../../common/zod';
import { PrismaService } from '../../prisma/prisma.service';
import { FinanceService } from '../finance/finance.service';

/**
 * Vasilhames retornáveis (cascos).
 *  - Cada produto pode levar um tipo de vasilhame (ex.: cerveja 600ml retornável → 1 garrafa por unidade).
 *  - Na venda: o cliente leva N cascos e devolve M vazios (padrão: troca, M = N). A diferença fica no saldo dele
 *    — exige cliente identificado.
 *  - Depois: o cliente devolve os cascos (RETURN) ou a empresa cobra o casco (CHARGE → conta a receber).
 *  - Cancelamento estorna os movimentos da venda; devolução de produto cheio abate a dívida que a venda criou.
 *  - "Completo" (gás e água): um produto pode SER a venda do vasilhame (containerSaleTypeId). Cada unidade vendida
 *    dispensa a devolução de um vazio daquele tipo: o cliente fica com o botijão/galão, sem dívida.
 *  - Estoque de vazios da empresa (container_stock_movements): entra com os vazios recebidos nas vendas e nas
 *    devoluções de clientes; sai na devolução ao distribuidor; a contagem ajusta.
 */
type Tx = Prisma.TransactionClient;
type Ctx = Pick<RequestContext, 'tenantId' | 'userId' | 'ip' | 'permissions'>;
export type ContainerReturn = { containerTypeId: string; quantity: string };
const q3 = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v).toDecimalPlaces(3);

@Injectable()
export class ContainersService {
  constructor(private readonly prisma: PrismaService, private readonly finance: FinanceService, private readonly audit: AuditService) {}

  // ---------- Tipos e vínculo com produtos ----------
  async types(tenantId: string) {
    const [types, products, sums] = await Promise.all([
      this.prisma.containerType.findMany({ where: { tenantId }, orderBy: { name: 'asc' } }),
      this.prisma.product.findMany({ where: { tenantId, OR: [{ containerTypeId: { not: null } }, { containerSaleTypeId: { not: null } }] }, select: { id: true, sku: true, description: true, baseUnit: true, containerTypeId: true, containerQty: true, containerSaleTypeId: true, salePrice: true, active: true } }),
      this.prisma.containerMovement.groupBy({ by: ['containerTypeId'], where: { tenantId, customerId: { not: null } }, _sum: { quantity: true } }),
    ]);
    return types.map((t) => ({
      ...t,
      withCustomers: q3(sums.find((s) => s.containerTypeId === t.id)?._sum.quantity ?? 0),
      products: products.filter((p) => p.containerTypeId === t.id),
      saleProducts: products.filter((p) => p.containerSaleTypeId === t.id && p.active),
    }));
  }

  async saveType(ctx: Ctx, id: string | null, input: { name: string; depositPrice: string; active?: boolean }) {
    const data = { name: input.name.trim(), depositPrice: money(input.depositPrice), active: input.active ?? true };
    const dup = await this.prisma.containerType.findFirst({ where: { tenantId: ctx.tenantId, name: data.name, ...(id ? { id: { not: id } } : {}) } });
    if (dup) throw new BusinessError('DUPLICATE', 'Já existe um vasilhame com esse nome');
    let t;
    if (id) {
      if (!(await this.prisma.containerType.findFirst({ where: { id, tenantId: ctx.tenantId } }))) throw new NotFound('Vasilhame');
      t = await this.prisma.containerType.update({ where: { id }, data });
    } else t = await this.prisma.containerType.create({ data: { tenantId: ctx.tenantId, ...data } });
    await this.audit.log(ctx as any, 'container.type', 'container_type', t.id, input);
    return t;
  }

  async linkProduct(ctx: Ctx, productId: string, input: { containerTypeId: string | null; containerQty: string }) {
    const p = await this.prisma.product.findFirst({ where: { id: productId, tenantId: ctx.tenantId } });
    if (!p) throw new NotFound('Produto');
    if (input.containerTypeId && !(await this.prisma.containerType.findFirst({ where: { id: input.containerTypeId, tenantId: ctx.tenantId } }))) throw new NotFound('Vasilhame');
    const qty = input.containerTypeId ? q3(input.containerQty) : ZERO;
    if (input.containerTypeId && qty.lte(0)) throw new BusinessError('INVALID_QTY', 'Informe quantos cascos vão em cada unidade');
    await this.prisma.product.update({ where: { id: productId }, data: { containerTypeId: input.containerTypeId, containerQty: qty } });
    await this.audit.log(ctx as any, 'container.link', 'product', productId, input);
    return { ok: true };
  }

  /** Liga (ou desliga) o produto que É a venda do vasilhame ("completo"). */
  async linkSaleProduct(ctx: Ctx, productId: string, containerTypeId: string | null) {
    const p = await this.prisma.product.findFirst({ where: { id: productId, tenantId: ctx.tenantId } });
    if (!p) throw new NotFound('Produto');
    if (containerTypeId) {
      if (!(await this.prisma.containerType.findFirst({ where: { id: containerTypeId, tenantId: ctx.tenantId } }))) throw new NotFound('Vasilhame');
      if (p.containerTypeId) throw new BusinessError('INVALID_LINK', 'Este produto já leva vasilhame (é o produto cheio). Use um produto separado para a venda do vasilhame.');
    }
    await this.prisma.product.update({ where: { id: productId }, data: { containerSaleTypeId: containerTypeId } });
    await this.audit.log(ctx as any, 'container.sale_link', 'product', productId, { containerTypeId });
    return { ok: true };
  }

  // ---------- Estoque de vazios da empresa ----------
  /** Por tipo: vazios na empresa, com clientes e cheios (estoque dos produtos que levam o vasilhame). */
  async stock(tenantId: string) {
    const [types, empties, withCustomers, products] = await Promise.all([
      this.prisma.containerType.findMany({ where: { tenantId, active: true }, orderBy: { name: 'asc' } }),
      this.prisma.containerStockMovement.groupBy({ by: ['containerTypeId'], where: { tenantId }, _sum: { quantity: true } }),
      this.prisma.containerMovement.groupBy({ by: ['containerTypeId'], where: { tenantId, customerId: { not: null } }, _sum: { quantity: true } }),
      this.prisma.product.findMany({ where: { tenantId, active: true, containerTypeId: { not: null } }, select: { id: true, containerTypeId: true, containerQty: true } }),
    ]);
    const bal = products.length
      ? await this.prisma.stockBalance.groupBy({ by: ['productId'], where: { tenantId, productId: { in: products.map((p) => p.id) } }, _sum: { quantity: true } })
      : [];
    return types.map((t) => {
      const full = products.filter((p) => p.containerTypeId === t.id)
        .reduce((a, p) => a.plus(D(bal.find((b) => b.productId === p.id)?._sum.quantity ?? 0).times(p.containerQty)), ZERO);
      return {
        containerTypeId: t.id, name: t.name,
        empty: q3(empties.find((e) => e.containerTypeId === t.id)?._sum.quantity ?? 0),
        withCustomers: q3(withCustomers.find((e) => e.containerTypeId === t.id)?._sum.quantity ?? 0),
        full: q3(full),
      };
    });
  }

  /** Movimento manual de vazios: devolução ao distribuidor (sai), compra (entra) ou contagem (fica igual ao contado). */
  async moveStock(ctx: Ctx, containerTypeId: string, input: { kind: 'SUPPLIER_RETURN' | 'PURCHASE' | 'COUNT'; quantity: string; note?: string }) {
    return this.prisma.tx(async (tx) => {
      const t = await tx.containerType.findFirst({ where: { id: containerTypeId, tenantId: ctx.tenantId } });
      if (!t) throw new NotFound('Vasilhame');
      const qty = q3(input.quantity);
      if (qty.isNegative() || (input.kind !== 'COUNT' && qty.isZero())) throw new BusinessError('INVALID_QTY', 'Quantidade inválida');
      // Trava o tipo de vasilhame: duas contagens ao mesmo tempo não se atropelam.
      await tx.$queryRaw`SELECT "id" FROM container_types WHERE "id" = ${containerTypeId} AND "tenantId" = ${ctx.tenantId} FOR UPDATE`;
      const cur = q3((await tx.containerStockMovement.aggregate({ where: { tenantId: ctx.tenantId, containerTypeId }, _sum: { quantity: true } }))._sum.quantity ?? 0);
      let delta: Dec;
      let kind: string = input.kind;
      if (input.kind === 'SUPPLIER_RETURN') {
        if (qty.gt(cur)) throw new BusinessError('CONTAINER_STOCK', `Só há ${cur.toString()} ${t.name} vazios na empresa`);
        delta = qty.negated();
      } else if (input.kind === 'PURCHASE') delta = qty;
      else {
        delta = qty.minus(cur);
        kind = 'ADJUST';
      }
      if (!delta.isZero()) {
        const note = input.note || (input.kind === 'SUPPLIER_RETURN' ? 'Vazios devolvidos ao distribuidor' : input.kind === 'PURCHASE' ? 'Vazios comprados' : `Contagem: ${qty.toString()}`);
        await tx.containerStockMovement.create({ data: { tenantId: ctx.tenantId, containerTypeId, kind, quantity: delta, userId: ctx.userId, note } });
      }
      await this.audit.log(ctx as any, 'container.stock', 'container_type', containerTypeId, input, tx);
      return { ok: true, empty: q3(cur.plus(delta)) };
    });
  }

  async stockHistory(tenantId: string, containerTypeId: string) {
    return this.prisma.containerStockMovement.findMany({ where: { tenantId, containerTypeId }, orderBy: { createdAt: 'desc' }, take: 100 });
  }

  // ---------- Saldos ----------
  private async balanceOf(tx: Tx | PrismaService, tenantId: string, customerId: string, containerTypeId: string) {
    const a = await tx.containerMovement.aggregate({ where: { tenantId, customerId, containerTypeId }, _sum: { quantity: true } });
    return q3(a._sum.quantity ?? 0);
  }

  /** Quem está com cascos (saldo diferente de zero). */
  async balances(tenantId: string) {
    const rows = await this.prisma.containerMovement.groupBy({ by: ['customerId', 'containerTypeId'], where: { tenantId, customerId: { not: null } }, _sum: { quantity: true }, _max: { createdAt: true } });
    const open = rows.filter((r) => !q3(r._sum.quantity ?? 0).isZero());
    const [customers, types] = await Promise.all([
      this.prisma.customer.findMany({ where: { tenantId, id: { in: open.map((r) => r.customerId!) } }, select: { id: true, name: true, phone: true } }),
      this.prisma.containerType.findMany({ where: { tenantId } }),
    ]);
    return open.map((r) => {
      const t = types.find((x) => x.id === r.containerTypeId)!;
      const quantity = q3(r._sum.quantity ?? 0);
      return { customer: customers.find((c) => c.id === r.customerId), containerType: { id: t.id, name: t.name }, quantity, depositValue: money(t.depositPrice.times(quantity)), lastMovementAt: r._max.createdAt };
    }).sort((a, b) => Number(b.depositValue) - Number(a.depositValue));
  }

  async customer(tenantId: string, customerId: string) {
    const [rows, types, moves] = await Promise.all([
      this.prisma.containerMovement.groupBy({ by: ['containerTypeId'], where: { tenantId, customerId }, _sum: { quantity: true } }),
      this.prisma.containerType.findMany({ where: { tenantId } }),
      this.prisma.containerMovement.findMany({ where: { tenantId, customerId }, orderBy: { createdAt: 'desc' }, take: 50 }),
    ]);
    const name = (id: string) => types.find((t) => t.id === id)?.name ?? '';
    return {
      balances: rows.filter((r) => !q3(r._sum.quantity ?? 0).isZero()).map((r) => ({ containerTypeId: r.containerTypeId, name: name(r.containerTypeId), quantity: q3(r._sum.quantity ?? 0) })),
      movements: moves.map((m) => ({ ...m, name: name(m.containerTypeId) })),
    };
  }

  // ---------- Venda ----------
  /** Quantos cascos cada tipo os itens levam. */
  async needed(tx: Tx, tenantId: string, lines: { product: { containerTypeId: string | null; containerQty: Dec; containerSaleTypeId?: string | null }; base: Dec }[]) {
    const out = new Map<string, Dec>();
    for (const l of lines) {
      if (!l.product.containerTypeId || l.product.containerQty.lte(0)) continue;
      out.set(l.product.containerTypeId, q3((out.get(l.product.containerTypeId) ?? ZERO).plus(l.base.times(l.product.containerQty))));
    }
    // "Completo": vasilhame vendido junto dispensa a devolução do vazio (nunca abaixo de zero).
    for (const l of lines) {
      const t = l.product.containerSaleTypeId;
      if (!t || !out.has(t)) continue;
      const left = out.get(t)!.minus(l.base);
      if (left.gt(0)) out.set(t, q3(left));
      else out.delete(t);
    }
    return out;
  }

  /**
   * Movimentos da venda. `returns` indefinido = troca (devolveu tudo). Retorna o resumo para o comprovante.
   */
  async onSale(tx: Tx, ctx: Ctx, sale: { id: string; number: number; customerId: string | null }, out: Map<string, Dec>, returns?: ContainerReturn[]) {
    const tenantId = ctx.tenantId;
    const ret = new Map<string, Dec>();
    if (returns) for (const r of returns) ret.set(r.containerTypeId, q3((ret.get(r.containerTypeId) ?? ZERO).plus(D(r.quantity))));
    else for (const [k, v] of out) ret.set(k, v);
    const ids = [...new Set([...out.keys(), ...ret.keys()])];
    if (!ids.length) return;
    const types = await tx.containerType.findMany({ where: { tenantId, id: { in: ids } } });
    if (types.length !== ids.length) throw new NotFound('Vasilhame');
    for (const id of ids) {
      const o = out.get(id) ?? ZERO;
      const r = ret.get(id) ?? ZERO;
      if (r.isNegative()) throw new BusinessError('INVALID_QTY', 'Quantidade de cascos inválida');
      const net = o.minus(r);
      const name = types.find((t) => t.id === id)!.name;
      // Vazios recebidos entram no estoque da empresa (com ou sem cliente identificado).
      if (r.gt(0)) await tx.containerStockMovement.create({ data: { tenantId, containerTypeId: id, kind: 'SALE', quantity: r, saleId: sale.id, userId: ctx.userId, note: `Vazios recebidos na venda #${sale.number}` } });
      if (!net.isZero() && !sale.customerId) {
        throw new BusinessError('CUSTOMER_REQUIRED', net.gt(0)
          ? `Faltam ${net.toString()} ${name} vazios: identifique o cliente para ele ficar devendo os cascos`
          : `Recebidos ${net.abs().toString()} ${name} a mais: identifique o cliente para abater o saldo dele`);
      }
      if (!sale.customerId) continue; // troca completa sem cliente: nada a controlar
      if (net.isNegative()) {
        await tx.$queryRaw`SELECT "id" FROM customers WHERE "id" = ${sale.customerId} AND "tenantId" = ${tenantId} FOR UPDATE`;
        const bal = await this.balanceOf(tx, tenantId, sale.customerId, id);
        if (bal.plus(net).isNegative()) throw new BusinessError('CONTAINER_EXCESS', `O cliente só tem ${bal.toString()} ${name} a devolver`);
      }
      const base = { tenantId, customerId: sale.customerId, containerTypeId: id, saleId: sale.id, userId: ctx.userId };
      if (o.gt(0)) await tx.containerMovement.create({ data: { ...base, type: 'OUT', quantity: o, note: `Venda #${sale.number}` } });
      if (r.gt(0)) await tx.containerMovement.create({ data: { ...base, type: 'RETURN', quantity: r.negated(), note: `Vazios entregues na venda #${sale.number}` } });
    }
  }

  /** Cancelamento: desfaz tudo o que a venda movimentou. */
  async reverseSale(tx: Tx, ctx: Ctx, sale: { id: string; number: number }) {
    const stock = await tx.containerStockMovement.groupBy({ by: ['containerTypeId'], where: { tenantId: ctx.tenantId, saleId: sale.id }, _sum: { quantity: true } });
    for (const st of stock) {
      const q = q3(st._sum.quantity ?? 0);
      if (!q.isZero()) await tx.containerStockMovement.create({ data: { tenantId: ctx.tenantId, containerTypeId: st.containerTypeId, kind: 'SALE_REVERSAL', quantity: q.negated(), saleId: sale.id, userId: ctx.userId, note: `Cancelamento da venda #${sale.number}` } });
    }
    const rows = await tx.containerMovement.groupBy({ by: ['customerId', 'containerTypeId'], where: { tenantId: ctx.tenantId, saleId: sale.id }, _sum: { quantity: true } });
    for (const r of rows) {
      const q = q3(r._sum.quantity ?? 0);
      if (q.isZero() || !r.customerId) continue;
      await tx.containerMovement.create({ data: { tenantId: ctx.tenantId, customerId: r.customerId, containerTypeId: r.containerTypeId, type: 'REVERSAL', quantity: q.negated(), saleId: sale.id, userId: ctx.userId, note: `Cancelamento da venda #${sale.number}` } });
    }
  }

  /** Devolução de produto cheio: o casco volta junto e abate a dívida que esta venda criou (sem passar dela). */
  async onProductReturn(tx: Tx, ctx: Ctx, sale: { id: string; number: number; customerId: string | null }, back: Map<string, Dec>) {
    if (!sale.customerId) return;
    for (const [typeId, qty] of back) {
      const a = await tx.containerMovement.aggregate({ where: { tenantId: ctx.tenantId, saleId: sale.id, containerTypeId: typeId }, _sum: { quantity: true } });
      const owed = q3(a._sum.quantity ?? 0);
      const take = Prisma.Decimal.min(owed, qty);
      if (take.lte(0)) continue;
      await tx.containerMovement.create({ data: { tenantId: ctx.tenantId, customerId: sale.customerId, containerTypeId: typeId, type: 'REVERSAL', quantity: take.negated(), saleId: sale.id, userId: ctx.userId, note: `Devolução de produto da venda #${sale.number}` } });
    }
  }

  /** Linhas do comprovante. */
  async receiptLines(tenantId: string, sale: { id: string; customerId: string | null }) {
    if (!sale.customerId) return [];
    const moves = await this.prisma.containerMovement.findMany({ where: { tenantId, saleId: sale.id } });
    if (!moves.length) return [];
    const types = await this.prisma.containerType.findMany({ where: { tenantId, id: { in: [...new Set(moves.map((m) => m.containerTypeId))] } } });
    const out: string[] = ['----------------------------------------', 'VASILHAMES'];
    for (const t of types) {
      const mine = moves.filter((m) => m.containerTypeId === t.id);
      const took = mine.filter((m) => m.type === 'OUT').reduce((a, m) => a.plus(m.quantity), ZERO);
      const gave = mine.filter((m) => m.type === 'RETURN').reduce((a, m) => a.plus(m.quantity.abs()), ZERO);
      const bal = await this.balanceOf(this.prisma, tenantId, sale.customerId, t.id);
      out.push(`${t.name}: levou ${took.toString()}, devolveu ${gave.toString()}`, `  Saldo de cascos com o cliente: ${bal.toString()}`);
    }
    return out;
  }

  // ---------- Depois da venda ----------
  async receive(ctx: Ctx, customerId: string, input: { containerTypeId: string; quantity: string; note?: string }) {
    return this.prisma.tx(async (tx) => {
      const { qty, name } = await this.prepare(tx, ctx, customerId, input.containerTypeId, input.quantity);
      await tx.containerMovement.create({ data: { tenantId: ctx.tenantId, customerId, containerTypeId: input.containerTypeId, type: 'RETURN', quantity: qty.negated(), userId: ctx.userId, note: input.note || 'Cascos devolvidos' } });
      await tx.containerStockMovement.create({ data: { tenantId: ctx.tenantId, containerTypeId: input.containerTypeId, kind: 'CUSTOMER_RETURN', quantity: qty, userId: ctx.userId, note: input.note || 'Cascos devolvidos pelo cliente' } });
      await this.audit.log(ctx as any, 'container.receive', 'customer', customerId, input, tx);
      return { ok: true, message: `${qty.toString()} ${name} recebidos` };
    });
  }

  /** Cobra o casco não devolvido (vira conta a receber pelo valor do casco). */
  async charge(ctx: Ctx, customerId: string, input: { containerTypeId: string; quantity: string; dueDays: number }) {
    return this.prisma.tx(async (tx) => {
      const { qty, type } = await this.prepare(tx, ctx, customerId, input.containerTypeId, input.quantity);
      const amount = money(type.depositPrice.times(qty));
      if (amount.lte(0)) throw new BusinessError('NO_DEPOSIT_PRICE', `Cadastre o valor do casco de "${type.name}" antes de cobrar`);
      const category = await tx.financialCategory.findFirst({ where: { tenantId: ctx.tenantId, kind: 'REVENUE', name: 'Vendas de mercadorias' } });
      const [rec] = await this.finance.createReceivables(tx, ctx, { customerId, description: `Cascos não devolvidos: ${qty.toString()} ${type.name}`, categoryId: category?.id }, {
        total: amount, installments: 1, firstDueDate: new Date(Date.now() + input.dueDays * 86400_000), intervalDays: 30,
      });
      await tx.containerMovement.create({ data: { tenantId: ctx.tenantId, customerId, containerTypeId: type.id, type: 'CHARGE', quantity: qty.negated(), receivableId: rec?.id, userId: ctx.userId, note: `Cobrado R$ ${amount.toFixed(2)}` } });
      await this.audit.log(ctx as any, 'container.charge', 'customer', customerId, { ...input, amount: amount.toString() }, tx);
      return { ok: true, amount, receivableId: rec?.id };
    });
  }

  async adjust(ctx: Ctx, customerId: string, input: { containerTypeId: string; quantity: string; note: string }) {
    return this.prisma.tx(async (tx) => {
      if (!(await tx.customer.findFirst({ where: { id: customerId, tenantId: ctx.tenantId } }))) throw new NotFound('Cliente');
      if (!(await tx.containerType.findFirst({ where: { id: input.containerTypeId, tenantId: ctx.tenantId } }))) throw new NotFound('Vasilhame');
      await tx.$queryRaw`SELECT "id" FROM customers WHERE "id" = ${customerId} AND "tenantId" = ${ctx.tenantId} FOR UPDATE`;
      const qty = q3(input.quantity);
      const bal = await this.balanceOf(tx, ctx.tenantId, customerId, input.containerTypeId);
      if (bal.plus(qty).isNegative()) throw new BusinessError('CONTAINER_EXCESS', 'O ajuste deixaria o saldo de cascos negativo');
      await tx.containerMovement.create({ data: { tenantId: ctx.tenantId, customerId, containerTypeId: input.containerTypeId, type: 'ADJUST', quantity: qty, userId: ctx.userId, note: input.note } });
      await this.audit.log(ctx as any, 'container.adjust', 'customer', customerId, input, tx);
      return { ok: true };
    });
  }

  private async prepare(tx: Tx, ctx: Ctx, customerId: string, typeId: string, quantity: string) {
    if (!(await tx.customer.findFirst({ where: { id: customerId, tenantId: ctx.tenantId } }))) throw new NotFound('Cliente');
    const type = await tx.containerType.findFirst({ where: { id: typeId, tenantId: ctx.tenantId } });
    if (!type) throw new NotFound('Vasilhame');
    await tx.$queryRaw`SELECT "id" FROM customers WHERE "id" = ${customerId} AND "tenantId" = ${ctx.tenantId} FOR UPDATE`;
    const qty = q3(quantity);
    if (qty.lte(0)) throw new BusinessError('INVALID_QTY', 'Quantidade inválida');
    const bal = await this.balanceOf(tx, ctx.tenantId, customerId, typeId);
    if (qty.gt(bal)) throw new BusinessError('CONTAINER_EXCESS', `O cliente está com ${bal.toString()} ${type.name}`);
    return { qty, type, name: type.name };
  }
}

const zQty = z.string().regex(/^\d{1,6}(\.\d{1,3})?$/, 'Quantidade inválida');
const typeSchema = z.object({ name: z.string().trim().min(2).max(60), depositPrice: z.string().regex(/^\d{1,7}(\.\d{1,2})?$/), active: z.boolean().optional() });
const linkSchema = z.object({ containerTypeId: z.string().max(64).nullable(), containerQty: zQty.default('1') });
const saleLinkSchema = z.object({ containerTypeId: z.string().max(64).nullable() });
const stockSchema = z.object({ kind: z.enum(['SUPPLIER_RETURN', 'PURCHASE', 'COUNT']), quantity: zQty, note: z.string().trim().max(200).optional() });
const moveSchema = z.object({ containerTypeId: z.string().max(64), quantity: zQty, note: z.string().trim().max(200).optional() });
const chargeSchema = z.object({ containerTypeId: z.string().max(64), quantity: zQty, dueDays: z.number().int().min(0).max(180).default(7) });
const adjustSchema = z.object({ containerTypeId: z.string().max(64), quantity: z.string().regex(/^-?\d{1,6}(\.\d{1,3})?$/).refine((v) => Number(v) !== 0, 'Quantidade inválida'), note: z.string().trim().min(3).max(200) });

@ApiTags('Vasilhames')
@Controller('containers')
export class ContainersController {
  constructor(private readonly containers: ContainersService) {}

  @Get('types')
  @Perms('customers.view')
  types(@Ctx() ctx: RequestContext) { return this.containers.types(ctx.tenantId); }

  @Post('types')
  @Perms('products.manage')
  @ZBody(typeSchema)
  create(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof typeSchema>) { return this.containers.saveType(ctx, null, body); }

  @Put('types/:id')
  @Perms('products.manage')
  @ZBody(typeSchema)
  update(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: z.infer<typeof typeSchema>) { return this.containers.saveType(ctx, id, body); }

  @Put('products/:id')
  @Perms('products.manage')
  @ZBody(linkSchema)
  link(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: z.infer<typeof linkSchema>) { return this.containers.linkProduct(ctx, id, body); }

  @Put('products/:id/sale')
  @Perms('products.manage')
  @ZBody(saleLinkSchema)
  linkSale(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: z.infer<typeof saleLinkSchema>) { return this.containers.linkSaleProduct(ctx, id, body.containerTypeId); }

  @Get('stock')
  @Perms('stock.view')
  stock(@Ctx() ctx: RequestContext) { return this.containers.stock(ctx.tenantId); }

  @Get('types/:id/stock')
  @Perms('stock.view')
  stockHistory(@Ctx() ctx: RequestContext, @Param('id') id: string) { return this.containers.stockHistory(ctx.tenantId, id); }

  @Post('types/:id/stock')
  @Perms('stock.adjust')
  @ZBody(stockSchema)
  moveStock(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: z.infer<typeof stockSchema>) { return this.containers.moveStock(ctx, id, body); }

  @Get('balances')
  @Perms('customers.view')
  balances(@Ctx() ctx: RequestContext) { return this.containers.balances(ctx.tenantId); }

  @Get('customers/:id')
  @Perms('customers.view')
  customer(@Ctx() ctx: RequestContext, @Param('id') id: string) { return this.containers.customer(ctx.tenantId, id); }

  @Post('customers/:id/receive')
  @Perms('customers.manage')
  @ZBody(moveSchema)
  receive(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: z.infer<typeof moveSchema>) { return this.containers.receive(ctx, id, body); }

  @Post('customers/:id/charge')
  @Perms('customers.credit')
  @ZBody(chargeSchema)
  charge(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: z.infer<typeof chargeSchema>) { return this.containers.charge(ctx, id, body); }

  @Post('customers/:id/adjust')
  @Perms('customers.credit')
  @ZBody(adjustSchema)
  adjust(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: z.infer<typeof adjustSchema>) { return this.containers.adjust(ctx, id, body); }
}
