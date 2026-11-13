import { Body, Controller, Get, HttpCode, Injectable, Param, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service';
import { Ctx, Perms, RequestContext } from '../../common/context';
import { BusinessError, NotFound } from '../../common/errors';
import { money, ZERO } from '../../common/money';
import { ZBody } from '../../common/zod';
import { PrismaService } from '../../prisma/prisma.service';

/**
 * Comodato: equipamentos da empresa emprestados a clientes (freezer, chopeira, jogo de mesas).
 * Um equipamento fica com um cliente por vez (índice único parcial no banco). Consumo mínimo mensal é opcional
 * e comparado com as compras do cliente no mês corrente (fuso de Brasília).
 */
type Ctx = Pick<RequestContext, 'tenantId' | 'userId' | 'ip' | 'permissions'>;

/** Início do mês corrente em Brasília (UTC-3, sem horário de verão). */
export function monthStartBR(now = new Date()) {
  const br = new Date(now.getTime() - 3 * 3600_000);
  return new Date(Date.UTC(br.getUTCFullYear(), br.getUTCMonth(), 1, 3));
}

const fmtDoc = (d?: string | null) => {
  if (!d) return '';
  if (d.length === 14) return d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');
  if (d.length === 11) return d.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4');
  return d;
};
const addr = (x: { street?: string | null; number?: string | null; district?: string | null; city?: string | null; state?: string | null; zipCode?: string | null }) =>
  [[x.street, x.number].filter(Boolean).join(', '), x.district, [x.city, x.state].filter(Boolean).join('/'), x.zipCode ? `CEP ${x.zipCode}` : ''].filter(Boolean).join(' — ');

@Injectable()
export class AssetsService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  /** Compras líquidas do cliente no mês (vendas concluídas menos devoluções). */
  private async monthPurchases(tenantId: string, customerIds: string[]) {
    if (!customerIds.length) return new Map<string, string>();
    const rows = await this.prisma.sale.groupBy({
      by: ['customerId'], where: { tenantId, customerId: { in: customerIds }, status: 'COMPLETED', completedAt: { gte: monthStartBR() } }, _sum: { total: true, returnedTotal: true },
    });
    return new Map(rows.map((r) => [r.customerId!, money((r._sum.total ?? ZERO).minus(r._sum.returnedTotal ?? ZERO)).toString()]));
  }

  async list(tenantId: string, customerId?: string) {
    const loans = await this.prisma.assetLoan.findMany({ where: { tenantId, endedAt: null, ...(customerId ? { customerId } : {}) } });
    const assets = await this.prisma.asset.findMany({ where: { tenantId, ...(customerId ? { id: { in: loans.map((l) => l.assetId) } } : {}) }, orderBy: { code: 'asc' } });
    const customers = await this.prisma.customer.findMany({ where: { tenantId, id: { in: loans.map((l) => l.customerId) } }, select: { id: true, name: true, phone: true } });
    const bought = await this.monthPurchases(tenantId, [...new Set(loans.map((l) => l.customerId))]);
    return assets.map((a) => {
      const l = loans.find((x) => x.assetId === a.id);
      const purchases = l ? bought.get(l.customerId) ?? '0' : null;
      return {
        ...a,
        loan: l ? {
          ...l, customer: customers.find((c) => c.id === l.customerId), monthPurchases: purchases,
          belowMinimum: !!l.minMonthlyPurchase && Number(purchases) < Number(l.minMonthlyPurchase),
        } : null,
      };
    });
  }

  async save(ctx: Ctx, id: string | null, input: { code: string; name: string; serial?: string | null; value: string; status?: 'AVAILABLE' | 'MAINTENANCE' | 'RETIRED'; notes?: string | null }) {
    const code = input.code.trim().toUpperCase();
    const dup = await this.prisma.asset.findFirst({ where: { tenantId: ctx.tenantId, code, ...(id ? { id: { not: id } } : {}) } });
    if (dup) throw new BusinessError('DUPLICATE', `Já existe um equipamento com o patrimônio ${code}`);
    const data = { code, name: input.name.trim(), serial: input.serial || null, value: money(input.value), notes: input.notes || null };
    let a;
    if (id) {
      const cur = await this.prisma.asset.findFirst({ where: { id, tenantId: ctx.tenantId } });
      if (!cur) throw new NotFound('Equipamento');
      if (input.status && input.status !== cur.status && cur.status === 'LOANED') throw new BusinessError('ASSET_LOANED', 'Registre a devolução antes de mudar a situação');
      a = await this.prisma.asset.update({ where: { id }, data: { ...data, ...(input.status && cur.status !== 'LOANED' ? { status: input.status } : {}) } });
    } else a = await this.prisma.asset.create({ data: { tenantId: ctx.tenantId, ...data } });
    await this.audit.log(ctx as any, 'asset.save', 'asset', a.id, input);
    return a;
  }

  async loan(ctx: Ctx, assetId: string, input: { customerId: string; minMonthlyPurchase?: string | null; expectedReturnAt?: string | null; notes?: string | null }) {
    return this.prisma.tx(async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM assets WHERE "id" = ${assetId} AND "tenantId" = ${ctx.tenantId} FOR UPDATE`;
      if (!locked.length) throw new NotFound('Equipamento');
      const a = await tx.asset.findUniqueOrThrow({ where: { id: assetId } });
      if (a.status !== 'AVAILABLE') throw new BusinessError('ASSET_UNAVAILABLE', a.status === 'LOANED' ? 'Equipamento já está emprestado' : 'Equipamento não está disponível');
      const c = await tx.customer.findFirst({ where: { id: input.customerId, tenantId: ctx.tenantId } });
      if (!c) throw new NotFound('Cliente');
      const loan = await tx.assetLoan.create({
        data: {
          tenantId: ctx.tenantId, assetId, customerId: c.id, createdById: ctx.userId, notes: input.notes || null,
          minMonthlyPurchase: input.minMonthlyPurchase ? money(input.minMonthlyPurchase) : null,
          expectedReturnAt: input.expectedReturnAt ? new Date(input.expectedReturnAt) : null,
        },
      });
      await tx.asset.update({ where: { id: assetId }, data: { status: 'LOANED' } });
      await this.audit.log(ctx as any, 'asset.loan', 'asset', assetId, { customerId: c.id, loanId: loan.id }, tx);
      return loan;
    });
  }

  async giveBack(ctx: Ctx, loanId: string, input: { returnNotes?: string | null; status: 'AVAILABLE' | 'MAINTENANCE' }) {
    return this.prisma.tx(async (tx) => {
      const l = await tx.assetLoan.findFirst({ where: { id: loanId, tenantId: ctx.tenantId } });
      if (!l) throw new NotFound('Empréstimo');
      if (l.endedAt) throw new BusinessError('ALREADY_RETURNED', 'Equipamento já devolvido');
      await tx.assetLoan.update({ where: { id: loanId }, data: { endedAt: new Date(), returnNotes: input.returnNotes || null } });
      await tx.asset.update({ where: { id: l.assetId }, data: { status: input.status } });
      await this.audit.log(ctx as any, 'asset.return', 'asset', l.assetId, { loanId, ...input }, tx);
      return { ok: true };
    });
  }

  async history(tenantId: string, assetId: string) {
    const loans = await this.prisma.assetLoan.findMany({ where: { tenantId, assetId }, orderBy: { startedAt: 'desc' } });
    const customers = await this.prisma.customer.findMany({ where: { tenantId, id: { in: loans.map((l) => l.customerId) } }, select: { id: true, name: true } });
    return loans.map((l) => ({ ...l, customer: customers.find((c) => c.id === l.customerId) }));
  }

  /** Termo de comodato (texto para imprimir e assinar). Modelo simples — a empresa deve validar com seu advogado. */
  async term(tenantId: string, loanId: string) {
    const l = await this.prisma.assetLoan.findFirst({ where: { id: loanId, tenantId } });
    if (!l) throw new NotFound('Empréstimo');
    const [a, c, co] = await Promise.all([
      this.prisma.asset.findUniqueOrThrow({ where: { id: l.assetId } }),
      this.prisma.customer.findUniqueOrThrow({ where: { id: l.customerId } }),
      this.prisma.company.findUnique({ where: { tenantId } }),
    ]);
    const brl = (v: any) => Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }).replace(/ /g, ' ');
    const d = (x: Date) => x.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
    const lines = [
      'TERMO DE COMODATO DE EQUIPAMENTO',
      '',
      `COMODANTE: ${co?.legalName ?? ''}${co?.document ? `, CNPJ ${fmtDoc(co.document)}` : ''}${co && addr(co) ? `, ${addr(co)}` : ''}.`,
      `COMODATÁRIO: ${c.name}${c.document ? `, ${c.document.length === 11 ? 'CPF' : 'CNPJ'} ${fmtDoc(c.document)}` : ''}${addr(c) ? `, ${addr(c)}` : ''}.`,
      '',
      `1. OBJETO. O COMODANTE empresta gratuitamente ao COMODATÁRIO o equipamento "${a.name}", patrimônio ${a.code}${a.serial ? `, número de série ${a.serial}` : ''}, em perfeito estado de funcionamento, avaliado em ${brl(a.value)}.`,
      `2. PRAZO. O empréstimo começa em ${d(l.startedAt)}${l.expectedReturnAt ? ` e vai até ${d(l.expectedReturnAt)}` : ' por prazo indeterminado'}, podendo o COMODANTE pedir a devolução a qualquer tempo, com aviso de 5 (cinco) dias.`,
      '3. USO. O equipamento deve ser usado somente no endereço acima, para armazenar e vender produtos adquiridos do COMODANTE, sendo proibido emprestar, alugar, vender ou retirar do local sem autorização por escrito.',
      l.minMonthlyPurchase ? `4. CONSUMO MÍNIMO. O COMODATÁRIO se compromete a comprar do COMODANTE no mínimo ${brl(l.minMonthlyPurchase)} por mês. O não cumprimento por 2 (dois) meses seguidos permite ao COMODANTE retirar o equipamento.` : '4. CONSUMO. O COMODATÁRIO se compromete a manter compras regulares de produtos do COMODANTE.',
      '5. CONSERVAÇÃO. O COMODATÁRIO responde pela guarda e conservação, arcando com danos causados por mau uso, furto, roubo ou extravio, no valor de avaliação acima. A manutenção por desgaste normal é do COMODANTE.',
      '6. DEVOLUÇÃO. Ao fim do contrato o equipamento será devolvido limpo e no estado em que foi recebido. Em caso de recusa, o COMODATÁRIO pagará o valor de avaliação, sem prejuízo das medidas legais.',
      l.notes ? `7. OBSERVAÇÕES. ${l.notes}` : '',
      '',
      `${co?.city ? `${co.city}${co.state ? `/${co.state}` : ''}, ` : ''}${d(new Date())}.`,
      '',
      '',
      '______________________________________          ______________________________________',
      'COMODANTE                                                         COMODATÁRIO',
    ].filter((x, i, arr) => x !== '' || arr[i - 1] !== '');
    return { title: `Termo de comodato — ${a.code} — ${c.name}`, text: lines.join('\n') };
  }
}

const money2 = z.string().regex(/^\d{1,8}(\.\d{1,2})?$/, 'Valor inválido');
const assetSchema = z.object({
  code: z.string().trim().min(1).max(30), name: z.string().trim().min(2).max(100), serial: z.string().trim().max(60).nullable().optional(),
  value: money2, status: z.enum(['AVAILABLE', 'MAINTENANCE', 'RETIRED']).optional(), notes: z.string().trim().max(500).nullable().optional(),
});
const loanSchema = z.object({ customerId: z.string().max(64), minMonthlyPurchase: money2.nullable().optional(), expectedReturnAt: z.string().datetime({ offset: true }).nullable().optional(), notes: z.string().trim().max(500).nullable().optional() });
const returnSchema = z.object({ returnNotes: z.string().trim().max(500).nullable().optional(), status: z.enum(['AVAILABLE', 'MAINTENANCE']).default('AVAILABLE') });

@ApiTags('Comodato')
@Controller('assets')
export class AssetsController {
  constructor(private readonly assets: AssetsService) {}

  @Get()
  @Perms('customers.view')
  list(@Ctx() ctx: RequestContext) { return this.assets.list(ctx.tenantId); }

  @Get('customer/:id')
  @Perms('customers.view')
  ofCustomer(@Ctx() ctx: RequestContext, @Param('id') id: string) { return this.assets.list(ctx.tenantId, id); }

  @Post()
  @Perms('customers.manage')
  @ZBody(assetSchema)
  create(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof assetSchema>) { return this.assets.save(ctx, null, body); }

  @Put(':id')
  @Perms('customers.manage')
  @ZBody(assetSchema)
  update(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: z.infer<typeof assetSchema>) { return this.assets.save(ctx, id, body); }

  @Get(':id/history')
  @Perms('customers.view')
  history(@Ctx() ctx: RequestContext, @Param('id') id: string) { return this.assets.history(ctx.tenantId, id); }

  @Post(':id/loan')
  @Perms('customers.manage')
  @ZBody(loanSchema)
  loan(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: z.infer<typeof loanSchema>) { return this.assets.loan(ctx, id, body); }

  @Post('loans/:id/return')
  @HttpCode(200)
  @Perms('customers.manage')
  @ZBody(returnSchema)
  giveBack(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: z.infer<typeof returnSchema>) { return this.assets.giveBack(ctx, id, body); }

  @Get('loans/:id/term')
  @Perms('customers.view')
  term(@Ctx() ctx: RequestContext, @Param('id') id: string) { return this.assets.term(ctx.tenantId, id); }
}
