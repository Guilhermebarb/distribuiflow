import { Injectable } from '@nestjs/common';
import { D, Dec, money, sum } from '../../common/money';
import { PrismaService } from '../../prisma/prisma.service';

export interface ReportResult {
  title: string;
  columns: { key: string; label: string; type?: 'money' | 'number' | 'date' | 'text' | 'percent' }[];
  rows: Record<string, unknown>[];
  totals?: Record<string, unknown>;
  notes?: string[];
}

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

export function period(from?: Date, to?: Date) {
  const end = to ?? new Date();
  const start = from ?? new Date(end.getTime() - 30 * 86400_000);
  return { gte: start, lte: end };
}

@Injectable()
export class ReportsService {
  constructor(private readonly prisma: PrismaService) {}

  private async tz(tenantId: string) {
    const c = await this.prisma.company.findUnique({ where: { tenantId }, select: { timezone: true } });
    return c?.timezone ?? 'America/Sao_Paulo';
  }

  private dayKey(d: Date, tz: string) {
    return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  }

  private monthKey(d: Date, tz: string) {
    return this.dayKey(d, tz).slice(0, 7);
  }

  private group<T>(rows: T[], key: (r: T) => string, init: () => Record<string, Dec | number>, add: (acc: Record<string, Dec | number>, r: T) => void) {
    const map = new Map<string, Record<string, Dec | number>>();
    for (const r of rows) {
      const k = key(r);
      if (!map.has(k)) map.set(k, init());
      add(map.get(k)!, r);
    }
    return map;
  }

  private str(o: Record<string, Dec | number>): Record<string, any> {
    return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'number' ? v : money(v).toString()]));
  }

  async completedSales(tenantId: string, from?: Date, to?: Date, extra: Record<string, unknown> = {}) {
    return this.prisma.sale.findMany({ where: { tenantId, status: 'COMPLETED', completedAt: period(from, to), ...extra }, include: { items: true, payments: true, returns: { include: { items: true } } } });
  }

  async salesByDay(tenantId: string, from?: Date, to?: Date, filters: { operatorId?: string; customerId?: string } = {}): Promise<ReportResult> {
    const tz = await this.tz(tenantId);
    const sales = await this.completedSales(tenantId, from, to, { ...(filters.operatorId ? { operatorId: filters.operatorId } : {}), ...(filters.customerId ? { customerId: filters.customerId } : {}) });
    const map = this.group(sales, (s) => this.dayKey(s.completedAt, tz), () => ({ count: 0, gross: D(0), discounts: D(0), returns: D(0), net: D(0) }), (a, s) => {
      a.count = (a.count as number) + 1;
      a.gross = (a.gross as Dec).plus(s.subtotal);
      a.discounts = (a.discounts as Dec).plus(s.discountTotal);
      a.returns = (a.returns as Dec).plus(s.returnedTotal);
      a.net = (a.net as Dec).plus(s.total.minus(s.returnedTotal));
    });
    const rows = [...map.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, v]) => ({ day, ...this.str(v), avgTicket: money((v.net as Dec).dividedBy(v.count as number)).toString() }));
    return {
      title: 'Vendas por dia',
      columns: [{ key: 'day', label: 'Dia', type: 'date' }, { key: 'count', label: 'Vendas', type: 'number' }, { key: 'gross', label: 'Bruto', type: 'money' }, { key: 'discounts', label: 'Descontos', type: 'money' }, { key: 'returns', label: 'Devoluções', type: 'money' }, { key: 'net', label: 'Líquido', type: 'money' }, { key: 'avgTicket', label: 'Ticket médio', type: 'money' }],
      rows,
      totals: { count: sales.length, net: money(sum(rows.map((r: any) => r.net as string))).toString() },
    };
  }

  async salesByOperator(tenantId: string, from?: Date, to?: Date): Promise<ReportResult> {
    const sales = await this.completedSales(tenantId, from, to);
    const users = await this.prisma.user.findMany({ where: { id: { in: [...new Set(sales.map((s) => s.operatorId))] } }, select: { id: true, name: true } });
    const um = new Map(users.map((u) => [u.id, u.name]));
    const map = this.group(sales, (s) => s.operatorId, () => ({ count: 0, net: D(0), discounts: D(0) }), (a, s) => {
      a.count = (a.count as number) + 1;
      a.net = (a.net as Dec).plus(s.total.minus(s.returnedTotal));
      a.discounts = (a.discounts as Dec).plus(s.discountTotal);
    });
    return {
      title: 'Vendas por operador',
      columns: [{ key: 'operator', label: 'Operador' }, { key: 'count', label: 'Vendas', type: 'number' }, { key: 'discounts', label: 'Descontos', type: 'money' }, { key: 'net', label: 'Líquido', type: 'money' }],
      rows: [...map.entries()].map(([id, v]) => ({ operator: um.get(id) ?? id, ...this.str(v) })).sort((a: any, b: any) => Number(b.net) - Number(a.net)),
    };
  }

  async salesByCustomer(tenantId: string, from?: Date, to?: Date): Promise<ReportResult> {
    const sales = await this.completedSales(tenantId, from, to);
    const customers = await this.prisma.customer.findMany({ where: { tenantId, id: { in: [...new Set(sales.map((s) => s.customerId).filter(Boolean))] as string[] } }, select: { id: true, name: true } });
    const cm = new Map(customers.map((c) => [c.id, c.name]));
    const map = this.group(sales, (s) => s.customerId ?? '—', () => ({ count: 0, net: D(0), onAccount: D(0) }), (a, s) => {
      a.count = (a.count as number) + 1;
      a.net = (a.net as Dec).plus(s.total.minus(s.returnedTotal));
      a.onAccount = (a.onAccount as Dec).plus(s.creditTotal);
    });
    return {
      title: 'Vendas por cliente',
      columns: [{ key: 'customer', label: 'Cliente' }, { key: 'count', label: 'Vendas', type: 'number' }, { key: 'onAccount', label: 'A prazo', type: 'money' }, { key: 'net', label: 'Líquido', type: 'money' }],
      rows: [...map.entries()].map(([id, v]) => ({ customer: id === '—' ? 'Consumidor não identificado' : cm.get(id) ?? id, ...this.str(v) })).sort((a: any, b: any) => Number(b.net) - Number(a.net)),
    };
  }

  async salesByProduct(tenantId: string, from?: Date, to?: Date, limit?: number, categoryId?: string): Promise<ReportResult> {
    const sales = await this.completedSales(tenantId, from, to);
    const items = sales.flatMap((s) => s.items);
    const products = await this.prisma.product.findMany({ where: { tenantId, id: { in: [...new Set(items.map((i) => i.productId))] } }, select: { id: true, sku: true, description: true, baseUnit: true, categoryId: true, category: { select: { name: true } } } });
    const pm = new Map(products.map((p) => [p.id, p]));
    const filtered = categoryId ? items.filter((i) => pm.get(i.productId)?.categoryId === categoryId) : items;
    const map = this.group(filtered, (i) => i.productId, () => ({ qty: D(0), revenue: D(0), cost: D(0) }), (a, i) => {
      const keptRatio = i.baseQuantity.minus(i.returnedBaseQuantity).dividedBy(i.baseQuantity);
      a.qty = (a.qty as Dec).plus(i.baseQuantity.minus(i.returnedBaseQuantity));
      a.revenue = (a.revenue as Dec).plus(i.total.times(keptRatio));
      a.cost = (a.cost as Dec).plus(i.costTotal.times(keptRatio));
    });
    let rows = [...map.entries()].map(([id, v]) => {
      const p = pm.get(id);
      const revenue = v.revenue as Dec;
      const margin = revenue.minus(v.cost as Dec);
      return {
        sku: p?.sku, description: p?.description, category: p?.category?.name ?? null, unit: p?.baseUnit, quantity: (v.qty as Dec).toString(),
        revenue: money(revenue).toString(), cost: money(v.cost as Dec).toString(), grossMargin: money(margin).toString(),
        marginPercent: revenue.gt(0) ? margin.dividedBy(revenue).times(100).toFixed(2) : '0',
      };
    });
    rows = rows.sort((a, b) => Number(b.revenue) - Number(a.revenue));
    if (limit) rows = rows.slice(0, limit);
    return {
      title: limit ? 'Produtos mais vendidos' : 'Vendas por produto',
      columns: [{ key: 'sku', label: 'SKU' }, { key: 'description', label: 'Produto' }, { key: 'category', label: 'Categoria' }, { key: 'quantity', label: 'Qtd (un. base)', type: 'number' }, { key: 'unit', label: 'Un.' }, { key: 'revenue', label: 'Receita', type: 'money' }, { key: 'cost', label: 'CMV', type: 'money' }, { key: 'grossMargin', label: 'Margem bruta', type: 'money' }, { key: 'marginPercent', label: 'Margem %', type: 'percent' }],
      rows,
    };
  }

  async salesByCategory(tenantId: string, from?: Date, to?: Date) {
    const r = await this.salesByProduct(tenantId, from, to);
    const map = this.group(r.rows, (x: any) => x.category ?? 'Sem categoria', () => ({ revenue: D(0) }), (a, x: any) => { a.revenue = (a.revenue as Dec).plus(x.revenue); });
    return [...map.entries()].map(([category, v]) => ({ category, revenue: money(v.revenue as Dec).toString() })).sort((a, b) => Number(b.revenue) - Number(a.revenue));
  }

  async paymentMix(tenantId: string, from?: Date, to?: Date) {
    const payments = await this.prisma.paymentTransaction.findMany({ where: { tenantId, status: 'CONFIRMED', saleId: { not: null }, confirmedAt: period(from, to) } });
    const map = this.group(payments, (p) => p.methodCode, () => ({ amount: D(0), count: 0 }), (a, p) => { a.amount = (a.amount as Dec).plus(p.amount); a.count = (a.count as number) + 1; });
    const sales = await this.completedSales(tenantId, from, to);
    const onAccount = sum(sales.map((s) => s.creditTotal));
    const rows: any[] = [...map.entries()].map(([method, v]) => ({ method, ...this.str(v) }));
    if (onAccount.gt(0)) rows.push({ method: 'STORE_CREDIT', amount: money(onAccount).toString(), count: sales.filter((s) => s.creditTotal.gt(0)).length });
    return rows;
  }

  async stockCurrent(tenantId: string, onlyBelowMin = false): Promise<ReportResult> {
    const products = await this.prisma.product.findMany({ where: { tenantId, active: true }, include: { balances: true, category: { select: { name: true } } }, orderBy: { description: 'asc' } });
    let rows = products.map((p) => {
      const qty = sum(p.balances.map((b) => b.quantity));
      const avg = p.balances[0]?.avgCost.gt(0) ? p.balances[0].avgCost : p.costPrice;
      return { sku: p.sku, description: p.description, category: p.category?.name ?? null, unit: p.baseUnit, quantity: qty.toString(), minStock: p.minStock.toString(), avgCost: avg.toString(), value: money(qty.times(avg)).toString(), belowMin: qty.lt(p.minStock) };
    });
    if (onlyBelowMin) rows = rows.filter((r) => r.belowMin);
    return {
      title: onlyBelowMin ? 'Produtos abaixo do mínimo' : 'Estoque atual',
      columns: [{ key: 'sku', label: 'SKU' }, { key: 'description', label: 'Produto' }, { key: 'category', label: 'Categoria' }, { key: 'quantity', label: 'Saldo', type: 'number' }, { key: 'unit', label: 'Un.' }, { key: 'minStock', label: 'Mínimo', type: 'number' }, { key: 'avgCost', label: 'Custo médio', type: 'money' }, { key: 'value', label: 'Valor em estoque', type: 'money' }],
      rows,
      totals: { value: money(sum(rows.map((r) => r.value))).toString(), count: rows.length },
    };
  }

  async stockMovements(tenantId: string, from?: Date, to?: Date, type?: string): Promise<ReportResult> {
    const mv = await this.prisma.stockMovement.findMany({ where: { tenantId, createdAt: period(from, to), ...(type ? { type: type as any } : {}) }, orderBy: { createdAt: 'desc' }, take: 5000 });
    const products = await this.prisma.product.findMany({ where: { tenantId, id: { in: [...new Set(mv.map((m) => m.productId))] } }, select: { id: true, sku: true, description: true } });
    const pm = new Map(products.map((p) => [p.id, p]));
    return {
      title: type === 'PURCHASE_IN' ? 'Entradas de mercadorias' : 'Histórico de movimentações',
      columns: [{ key: 'createdAt', label: 'Data', type: 'date' }, { key: 'sku', label: 'SKU' }, { key: 'product', label: 'Produto' }, { key: 'type', label: 'Tipo' }, { key: 'quantity', label: 'Quantidade', type: 'number' }, { key: 'balanceAfter', label: 'Saldo após', type: 'number' }, { key: 'unitCost', label: 'Custo un.', type: 'money' }, { key: 'reference', label: 'Referência' }, { key: 'reason', label: 'Justificativa' }],
      rows: mv.map((m) => ({ createdAt: m.createdAt, sku: pm.get(m.productId)?.sku, product: pm.get(m.productId)?.description, type: m.type, quantity: m.quantity.toString(), balanceAfter: m.balanceAfter.toString(), unitCost: m.unitCost?.toString(), reference: m.reference, reason: m.reason })),
    };
  }

  async purchasesBySupplier(tenantId: string, from?: Date, to?: Date): Promise<ReportResult> {
    const receipts = await this.prisma.goodsReceipt.findMany({ where: { tenantId, receivedAt: period(from, to) }, include: { purchaseOrder: { include: { supplier: { select: { name: true } } } } } });
    const map = this.group(receipts, (r) => r.purchaseOrder.supplier.name, () => ({ receipts: 0, total: D(0) }), (a, r) => { a.receipts = (a.receipts as number) + 1; a.total = (a.total as Dec).plus(r.total); });
    return {
      title: 'Compras por fornecedor (recebidas)',
      columns: [{ key: 'supplier', label: 'Fornecedor' }, { key: 'receipts', label: 'Recebimentos', type: 'number' }, { key: 'total', label: 'Total', type: 'money' }],
      rows: [...map.entries()].map(([supplier, v]) => ({ supplier, ...this.str(v) })).sort((a: any, b: any) => Number(b.total) - Number(a.total)),
    };
  }

  async titles(tenantId: string, kind: 'payable' | 'receivable', from?: Date, to?: Date, onlyOverdue = false): Promise<ReportResult> {
    const where: any = { tenantId, status: { in: ['OPEN', 'PARTIAL'] }, ...(onlyOverdue ? { dueDate: { lt: new Date() } } : from || to ? { dueDate: period(from, to) } : {}) };
    const rows =
      kind === 'payable'
        ? (await this.prisma.accountPayable.findMany({ where, include: { supplier: { select: { name: true } } }, orderBy: { dueDate: 'asc' } })).map((t) => ({ dueDate: t.dueDate, partner: t.supplier?.name, description: t.description, amount: t.amount.toString(), paid: t.paidAmount.toString(), open: t.amount.minus(t.paidAmount).toString(), status: t.status, daysOverdue: Math.max(0, Math.floor((Date.now() - t.dueDate.getTime()) / 86400_000)) }))
        : (await this.prisma.accountReceivable.findMany({ where, include: { customer: { select: { name: true } } }, orderBy: { dueDate: 'asc' } })).map((t) => ({ dueDate: t.dueDate, partner: t.customer?.name, description: t.description, amount: t.amount.toString(), paid: t.receivedAmount.toString(), open: t.amount.minus(t.receivedAmount).toString(), status: t.status, daysOverdue: Math.max(0, Math.floor((Date.now() - t.dueDate.getTime()) / 86400_000)) }));
    return {
      title: onlyOverdue ? 'Inadimplência (títulos vencidos a receber)' : kind === 'payable' ? 'Contas a pagar em aberto' : 'Contas a receber em aberto',
      columns: [{ key: 'dueDate', label: 'Vencimento', type: 'date' }, { key: 'partner', label: kind === 'payable' ? 'Fornecedor' : 'Cliente' }, { key: 'description', label: 'Descrição' }, { key: 'amount', label: 'Valor', type: 'money' }, { key: 'paid', label: 'Baixado', type: 'money' }, { key: 'open', label: 'Em aberto', type: 'money' }, { key: 'daysOverdue', label: 'Dias atraso', type: 'number' }, { key: 'status', label: 'Situação' }],
      rows,
      totals: { open: money(sum(rows.map((r) => r.open))).toString(), count: rows.length },
    };
  }

  /** Fluxo de caixa realizado (livro das contas, sem transferências internas) e projetado (títulos em aberto). */
  async cashFlow(tenantId: string, from?: Date, to?: Date) {
    const tz = await this.tz(tenantId);
    const p = period(from, to);
    const mv = await this.prisma.bankMovement.findMany({ where: { tenantId, occurredAt: p, kind: { notIn: ['TRANSFER_IN', 'TRANSFER_OUT'] } } });
    const realized = this.group(mv, (m) => this.dayKey(m.occurredAt, tz), () => ({ inflow: D(0), outflow: D(0) }), (a, m) => {
      if (m.amount.isPositive()) a.inflow = (a.inflow as Dec).plus(m.amount);
      else a.outflow = (a.outflow as Dec).plus(m.amount.abs());
    });
    const projectionEnd = new Date(Date.now() + 90 * 86400_000);
    const [pay, rec] = await Promise.all([
      this.prisma.accountPayable.findMany({ where: { tenantId, status: { in: ['OPEN', 'PARTIAL'] }, dueDate: { lte: projectionEnd } } }),
      this.prisma.accountReceivable.findMany({ where: { tenantId, status: { in: ['OPEN', 'PARTIAL'] }, dueDate: { lte: projectionEnd } } }),
    ]);
    const proj = new Map<string, { inflow: Dec; outflow: Dec }>();
    const today = this.dayKey(new Date(), tz);
    const k = (d: Date) => { const key = this.dayKey(d, tz); return key < today ? today : key; }; // vencidos entram em "hoje"
    for (const r of rec) { const key = k(r.dueDate); const e = proj.get(key) ?? { inflow: D(0), outflow: D(0) }; e.inflow = e.inflow.plus(r.amount.minus(r.receivedAmount)); proj.set(key, e); }
    for (const r of pay) { const key = k(r.dueDate); const e = proj.get(key) ?? { inflow: D(0), outflow: D(0) }; e.outflow = e.outflow.plus(r.amount.minus(r.paidAmount)); proj.set(key, e); }
    const accounts = await this.prisma.financialAccount.findMany({ where: { tenantId, active: true } });
    let running = sum(accounts.map((a) => a.balance));
    const projected = [...proj.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, v]) => {
      running = running.plus(v.inflow).minus(v.outflow);
      return { day, inflow: money(v.inflow).toString(), outflow: money(v.outflow).toString(), projectedBalance: money(running).toString() };
    });
    return {
      realized: [...realized.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, v]) => ({ day, inflow: money(v.inflow as Dec).toString(), outflow: money(v.outflow as Dec).toString(), net: money((v.inflow as Dec).minus(v.outflow as Dec)).toString() })),
      projected,
      currentBalance: money(sum(accounts.map((a) => a.balance))).toString(),
      notes: ['Transferências entre contas próprias não entram no fluxo realizado.', 'Títulos vencidos e não baixados aparecem na data de hoje na projeção.'],
    };
  }

  /** Demonstrativo de resultado GERENCIAL (não substitui a escrituração contábil oficial). */
  async managementResult(tenantId: string, from?: Date, to?: Date) {
    const p = period(from, to);
    const sales = await this.completedSales(tenantId, from, to);
    const returns = await this.prisma.salesReturn.findMany({ where: { tenantId, createdAt: p }, include: { items: true } });
    const gross = sum(sales.map((s) => s.subtotal));
    const discounts = sum(sales.map((s) => s.discountTotal));
    const returnsTotal = sum(returns.map((r) => r.total));
    const deliveryFees = sum(sales.map((s) => s.deliveryFee));
    const netRevenue = gross.minus(discounts).minus(returnsTotal).plus(deliveryFees);
    const cogs = sum(sales.map((s) => s.costTotal)).minus(sum(returns.flatMap((r) => r.items.map((i) => i.costAmount))));
    const grossProfit = netRevenue.minus(cogs);
    const purchaseCat = await this.prisma.financialCategory.findMany({ where: { tenantId, kind: 'EXPENSE', name: 'Compra de mercadorias' }, select: { id: true } });
    const expensesRaw = await this.prisma.accountPayable.findMany({ where: { tenantId, status: { not: 'CANCELLED' }, issueDate: p, goodsReceiptId: null, OR: [{ categoryId: null }, { categoryId: { notIn: purchaseCat.map((c) => c.id) } }] } });
    const cats = await this.prisma.financialCategory.findMany({ where: { tenantId } });
    const cm = new Map(cats.map((c) => [c.id, c.name]));
    const byCat = this.group(expensesRaw, (e) => (e.categoryId ? cm.get(e.categoryId) ?? 'Outras' : 'Sem categoria'), () => ({ amount: D(0) }), (a, e) => { a.amount = (a.amount as Dec).plus(e.amount); });
    const cardFees = sum((await this.prisma.paymentTransaction.findMany({ where: { tenantId, status: 'CONFIRMED', confirmedAt: p } })).map((t) => t.feeAmount));
    const expenses = sum(expensesRaw.map((e) => e.amount)).plus(cardFees);
    const received = sum((await this.prisma.bankMovement.findMany({ where: { tenantId, occurredAt: p, kind: { in: ['SALE_RECEIPT', 'RECEIVABLE_SETTLEMENT'] } } })).map((m) => m.amount));
    const s = (v: Dec) => money(v).toString();
    return {
      period: { from: p.gte, to: p.lte },
      billing: s(gross),
      discounts: s(discounts),
      returns: s(returnsTotal),
      deliveryFees: s(deliveryFees),
      netRevenue: s(netRevenue),
      cogs: s(cogs),
      grossProfit: s(grossProfit),
      grossMarginPercent: netRevenue.gt(0) ? grossProfit.dividedBy(netRevenue).times(100).toFixed(2) : '0',
      expensesByCategory: [...byCat.entries()].map(([category, v]) => ({ category, amount: s(v.amount as Dec) })).concat(cardFees.gt(0) ? [{ category: 'Taxas de cartão', amount: s(cardFees) }] : []),
      operatingExpenses: s(expenses),
      managementResult: s(grossProfit.minus(expenses)),
      receivedInPeriod: s(received),
      notes: [
        'Demonstrativo gerencial: não substitui a escrituração contábil oficial.',
        'Faturamento = vendas de mercadorias concluídas (bruto). Receita líquida desconta descontos e devoluções e soma as taxas de entrega.',
        'Recebido no período = entradas efetivas em contas (vendas à vista e baixas de crediário), regime de caixa.',
        'Compras de mercadorias não são despesa: entram no estoque e viram CMV quando vendidas.',
        'Despesas pelo regime de competência (data de emissão do título).',
      ],
    };
  }

  /** Pedidos por canal (entregues e cancelados) — mostra de onde vêm as vendas. */
  async ordersByChannel(tenantId: string, from?: Date, to?: Date): Promise<ReportResult> {
    const labels: Record<string, string> = { WHATSAPP: 'WhatsApp', PHONE: 'Telefone', COUNTER: 'Balcão', ONLINE_LINK: 'Link de pedidos', IFOOD: 'iFood', ZE_DELIVERY: 'Zé Delivery', RAPPI: 'Rappi', AIQFOME: 'Aiqfome', FIELD_SALES: 'Vendedor externo', OTHER: 'Outro' };
    const orders = await this.prisma.order.findMany({ where: { tenantId, createdAt: period(from, to) }, select: { channel: true, status: true, total: true, deliveryFee: true } });
    const map = this.group(orders, (o) => o.channel, () => ({ orders: 0, delivered: 0, cancelled: 0, revenue: D(0), fees: D(0) }), (a, o) => {
      a.orders = (a.orders as number) + 1;
      if (o.status === 'DELIVERED') { a.delivered = (a.delivered as number) + 1; a.revenue = (a.revenue as Dec).plus(o.total); a.fees = (a.fees as Dec).plus(o.deliveryFee); }
      if (o.status === 'CANCELLED') a.cancelled = (a.cancelled as number) + 1;
    });
    return {
      title: 'Pedidos por canal',
      columns: [{ key: 'channel', label: 'Canal' }, { key: 'orders', label: 'Pedidos', type: 'number' }, { key: 'delivered', label: 'Entregues', type: 'number' }, { key: 'cancelled', label: 'Cancelados', type: 'number' }, { key: 'revenue', label: 'Faturado', type: 'money' }, { key: 'fees', label: 'Taxas de entrega', type: 'money' }, { key: 'avg', label: 'Ticket médio', type: 'money' }],
      rows: [...map.entries()].map(([k, v]) => ({ channel: labels[k] ?? k, ...this.str(v), avg: (v.delivered as number) ? money((v.revenue as Dec).dividedBy(v.delivered as number)).toString() : '0' })).sort((a: any, b: any) => Number(b.revenue) - Number(a.revenue)),
    };
  }

  async cashClosings(tenantId: string, from?: Date, to?: Date, onlyDifferences = false): Promise<ReportResult> {
    const rows = await this.prisma.cashClosing.findMany({ where: { tenantId, createdAt: period(from, to), ...(onlyDifferences ? { NOT: { difference: 0 } } : {}) }, include: { session: { include: { register: true } } }, orderBy: { createdAt: 'desc' } });
    const users = await this.prisma.user.findMany({ where: { id: { in: [...new Set(rows.flatMap((r) => [r.closedById, r.session.openedById]))] } }, select: { id: true, name: true } });
    const um = new Map(users.map((u) => [u.id, u.name]));
    return {
      title: onlyDifferences ? 'Diferenças de caixa' : 'Fechamentos de caixa',
      columns: [{ key: 'closedAt', label: 'Fechamento', type: 'date' }, { key: 'register', label: 'Terminal' }, { key: 'operator', label: 'Operador' }, { key: 'expectedCash', label: 'Esperado', type: 'money' }, { key: 'countedCash', label: 'Contado', type: 'money' }, { key: 'difference', label: 'Diferença', type: 'money' }, { key: 'totalPix', label: 'Pix', type: 'money' }, { key: 'totalCards', label: 'Cartões', type: 'money' }, { key: 'totalOnAccount', label: 'A prazo', type: 'money' }, { key: 'reviewed', label: 'Conferido' }],
      rows: rows.map((r) => ({ closedAt: r.createdAt, register: r.session.register.name, operator: um.get(r.session.openedById), expectedCash: r.expectedCash.toString(), countedCash: r.countedCash.toString(), difference: r.difference.toString(), totalPix: r.totalPix.toString(), totalCards: r.totalDebit.plus(r.totalCredit).toString(), totalOnAccount: r.totalOnAccount.toString(), reviewed: r.reviewedById ? 'Sim' : 'Não' })),
      totals: { difference: money(sum(rows.map((r) => r.difference))).toString() },
    };
  }

  async grossMargin(tenantId: string, from?: Date, to?: Date): Promise<ReportResult> {
    const r = await this.salesByProduct(tenantId, from, to);
    const revenue = sum(r.rows.map((x: any) => x.revenue));
    const cost = sum(r.rows.map((x: any) => x.cost));
    return { ...r, title: 'Margem bruta estimada por produto', totals: { revenue: money(revenue).toString(), cost: money(cost).toString(), margin: money(revenue.minus(cost)).toString(), marginPercent: revenue.gt(0) ? revenue.minus(cost).dividedBy(revenue).times(100).toFixed(2) : '0' }, notes: ['Estimativa pelo custo médio no momento da venda.'] };
  }

  async expensesByCategory(tenantId: string, from?: Date, to?: Date): Promise<ReportResult> {
    const dre = await this.managementResult(tenantId, from, to);
    return { title: 'Despesas por categoria', columns: [{ key: 'category', label: 'Categoria' }, { key: 'amount', label: 'Valor', type: 'money' }], rows: dre.expensesByCategory, totals: { amount: dre.operatingExpenses } };
  }

  async auditLog(tenantId: string, from?: Date, to?: Date): Promise<ReportResult> {
    const logs = await this.prisma.auditLog.findMany({ where: { tenantId, createdAt: period(from, to) }, orderBy: { createdAt: 'desc' }, take: 5000 });
    const users = await this.prisma.user.findMany({ where: { id: { in: [...new Set(logs.map((l) => l.userId).filter(Boolean))] as string[] } }, select: { id: true, name: true } });
    const um = new Map(users.map((u) => [u.id, u.name]));
    return {
      title: 'Histórico de auditoria',
      columns: [{ key: 'createdAt', label: 'Data', type: 'date' }, { key: 'user', label: 'Usuário' }, { key: 'action', label: 'Ação' }, { key: 'entity', label: 'Entidade' }, { key: 'entityId', label: 'ID' }, { key: 'ip', label: 'IP' }],
      rows: logs.map((l) => ({ createdAt: l.createdAt, user: l.userId ? um.get(l.userId) : null, action: l.action, entity: l.entity, entityId: l.entityId, ip: l.ip })),
    };
  }

  async monthlyRevenue(tenantId: string, months = 12) {
    const tz = await this.tz(tenantId);
    const from = new Date(new Date().getFullYear(), new Date().getMonth() - (months - 1), 1);
    const sales = await this.completedSales(tenantId, from, new Date());
    const map = this.group(sales, (s) => this.monthKey(s.completedAt, tz), () => ({ revenue: D(0) }), (a, s) => { a.revenue = (a.revenue as Dec).plus(s.total.minus(s.returnedTotal)); });
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([month, v]) => ({ month, revenue: money(v.revenue as Dec).toString() }));
  }

  todayRange(tz: string) {
    const now = new Date();
    const key = this.dayKey(now, tz);
    // Aproximação: início do dia no fuso da empresa via offset atual.
    const offsetMin = -Number(new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'shortOffset' }).formatToParts(now).find((p) => p.type === 'timeZoneName')?.value.replace('GMT', '') || 0) * 60;
    const start = new Date(`${key}T00:00:00.000Z`);
    start.setUTCMinutes(start.getUTCMinutes() + offsetMin);
    return { start, end: now, startOfDay };
  }

  /** Lotes com saldo que vencem em até `days` dias (inclui vencidos). */
  async lotsExpiring(tenantId: string, days = 30): Promise<ReportResult> {
    const limit = new Date(Date.now() + days * 86400_000);
    const rows = await this.prisma.stockLotBalance.findMany({
      where: { tenantId, quantity: { gt: 0 }, lot: { expiresAt: { lte: limit } } },
      include: { lot: true }, orderBy: { lot: { expiresAt: 'asc' } },
    });
    const [products, whs] = await Promise.all([
      this.prisma.product.findMany({ where: { tenantId, id: { in: [...new Set(rows.map((r) => r.lot.productId))] } }, select: { id: true, sku: true, description: true, baseUnit: true, costPrice: true } }),
      this.prisma.warehouse.findMany({ where: { tenantId }, select: { id: true, name: true } }),
    ]);
    const pm = new Map(products.map((p) => [p.id, p]));
    const wm = new Map(whs.map((w) => [w.id, w.name]));
    const today = new Date(); today.setHours(0, 0, 0, 0);
    return {
      title: `Lotes vencidos ou vencendo em até ${days} dias`,
      columns: [
        { key: 'sku', label: 'SKU' }, { key: 'description', label: 'Produto' }, { key: 'lot', label: 'Lote' }, { key: 'expiresAt', label: 'Validade', type: 'date' },
        { key: 'days', label: 'Dias', type: 'number' }, { key: 'warehouse', label: 'Depósito' }, { key: 'quantity', label: 'Quantidade', type: 'number' }, { key: 'unit', label: 'Un.' },
        { key: 'value', label: 'Valor (custo)', type: 'money' },
      ],
      rows: rows.map((r) => {
        const p = pm.get(r.lot.productId);
        return {
          sku: p?.sku, description: p?.description, lot: r.lot.code, expiresAt: r.lot.expiresAt, days: Math.floor((r.lot.expiresAt!.getTime() - today.getTime()) / 86400_000),
          warehouse: wm.get(r.warehouseId), quantity: r.quantity.toString(), unit: p?.baseUnit, value: money(r.quantity.times(p?.costPrice ?? 0)).toString(),
        };
      }),
      notes: ['Dias negativos = lote já vencido (não é usado nas vendas). Dê baixa como perda em Estoque › Ajuste / perda, escolhendo o lote.'],
    };
  }

  tzOf(tenantId: string) {
    return this.tz(tenantId);
  }
}
