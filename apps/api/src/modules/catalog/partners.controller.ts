import { Body, Controller, Get, Param, Patch, Post, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import type { Response } from 'express';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service';
import { isValidDocument, maskDocument, onlyDigits } from '../../common/br';
import { Ctx, Perms, RequestContext } from '../../common/context';
import { parseCsv, sendCsv, toCsv } from '../../common/csv';
import { rowsFromUpload, sendXlsx, toXlsx, XlsxColumn } from '../../common/xlsx';
import { parseNumber } from './products.controller';
import { Forbidden, NotFound } from '../../common/errors';
import { D } from '../../common/money';
import { ZBody, ZQuery, zNonNegDecimal, zPage } from '../../common/zod';
import { PrismaService } from '../../prisma/prisma.service';

const doc = z
  .string()
  .max(20)
  .transform(onlyDigits)
  .refine((d) => d === '' || isValidDocument(d), 'CPF/CNPJ inválido')
  .transform((d) => d || null);

const address = {
  street: z.string().max(150).nullish(),
  number: z.string().max(20).nullish(),
  district: z.string().max(80).nullish(),
  city: z.string().max(80).nullish(),
  state: z.string().length(2).nullish(),
  zipCode: z.string().max(10).nullish(),
};
const customerSchema = z.object({
  type: z.enum(['PF', 'PJ']).default('PJ'),
  name: z.string().min(2).max(150),
  tradeName: z.string().max(150).nullish(),
  document: doc.nullish(),
  stateRegistration: z.string().max(30).nullish(),
  contactName: z.string().max(100).nullish(),
  phone: z.string().max(20).nullish(),
  whatsapp: z.string().max(20).nullish(),
  email: z.string().email().nullish(),
  ...address,
  creditLimit: zNonNegDecimal.optional(),
  paymentTermsDays: z.number().int().min(0).max(365).nullish(),
  priceListId: z.string().nullish(),
  status: z.enum(['ACTIVE', 'BLOCKED', 'INACTIVE']).optional(),
  notes: z.string().max(1000).nullish(),
  sellerId: z.string().max(64).nullish(),
  visitWeekdays: z.array(z.number().int().min(0).max(6)).max(7).optional(),
});
const supplierSchema = z.object({
  name: z.string().min(2).max(150),
  tradeName: z.string().max(150).nullish(),
  document: doc.nullish(),
  stateRegistration: z.string().max(30).nullish(),
  contactName: z.string().max(100).nullish(),
  phone: z.string().max(20).nullish(),
  email: z.string().email().nullish(),
  city: z.string().max(80).nullish(),
  state: z.string().length(2).nullish(),
  notes: z.string().max(1000).nullish(),
  active: z.boolean().optional(),
});
const formatQuery = z.object({ format: z.enum(['csv', 'xlsx']).default('csv') });
const importSchema = z.object({
  mapping: z.record(z.string().max(60), z.string().max(120)).nullish(), file: z.string().max(7_000_000).optional(), csv: z.string().max(2_000_000).optional(), fileName: z.string().max(200).optional() })
  .refine((v) => v.csv || v.file, 'Envie um arquivo .xlsx ou .csv');
/** Colunas da planilha de clientes (exportação = modelo de importação). */
const CUSTOMER_COLUMNS: XlsxColumn[] = [
  { key: 'name', label: 'nome', width: 36 }, { key: 'tradeName', label: 'fantasia' }, { key: 'type', label: 'tipo' }, { key: 'document', label: 'cpf_cnpj', width: 18 },
  { key: 'stateRegistration', label: 'inscricao_estadual' }, { key: 'contactName', label: 'contato' }, { key: 'phone', label: 'telefone' }, { key: 'whatsapp', label: 'whatsapp' },
  { key: 'email', label: 'email', width: 28 }, { key: 'zipCode', label: 'cep' }, { key: 'street', label: 'logradouro', width: 30 }, { key: 'number', label: 'numero' },
  { key: 'district', label: 'bairro' }, { key: 'city', label: 'cidade' }, { key: 'state', label: 'uf' },
  { key: 'creditLimit', label: 'limite_credito', type: 'money' }, { key: 'paymentTermsDays', label: 'prazo_dias', type: 'number' }, { key: 'status', label: 'status' },
];
const listQuery = zPage.extend({ status: z.string().optional(), overdue: z.enum(['true', 'false']).optional() });

@ApiTags('Clientes')
@Controller('customers')
export class CustomersController {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  @Get()
  @Perms('customers.view')
  @ZQuery(listQuery)
  async list(@Ctx() ctx: RequestContext, @Query() q: z.infer<typeof listQuery>) {
    const where: Prisma.CustomerWhereInput = {
      tenantId: ctx.tenantId,
      ...(q.status ? { status: q.status as any } : {}),
      ...(q.q ? { OR: [{ name: { contains: q.q, mode: 'insensitive' } }, { tradeName: { contains: q.q, mode: 'insensitive' } }, { document: { contains: onlyDigits(q.q) || q.q } }] } : {}),
      ...(q.overdue === 'true' ? { receivables: { some: { status: { in: ['OPEN', 'PARTIAL'] }, dueDate: { lt: new Date() } } } } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.customer.findMany({
        where, orderBy: { name: 'asc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize,
        select: { id: true, type: true, name: true, tradeName: true, document: true, phone: true, city: true, state: true, status: true, creditLimit: true, priceListId: true },
      }),
      this.prisma.customer.count({ where }),
    ]);
    // Minimização de dados (LGPD): CPF mascarado em listagens.
    return { items: items.map((c) => ({ ...c, document: c.type === 'PF' ? maskDocument(c.document) : maskDocument(c.document) })), total, page: q.page, pageSize: q.pageSize };
  }

  @Get('export')
  @Perms('customers.export')
  @ZQuery(formatQuery)
  async export(@Ctx() ctx: RequestContext, @Query() q: z.infer<typeof formatQuery>, @Res() res: Response) {
    const items = await this.prisma.customer.findMany({ where: { tenantId: ctx.tenantId }, orderBy: { name: 'asc' } });
    await this.audit.log(ctx, 'customers.export', 'customer', null, { count: items.length, format: q.format });
    if (q.format === 'xlsx') return sendXlsx(res, 'clientes.xlsx', await toXlsx('Clientes', items as any, CUSTOMER_COLUMNS));
    sendCsv(res, 'clientes.csv', toCsv(items as any, CUSTOMER_COLUMNS));
  }

  @Get('import-template')
  @Perms('customers.manage')
  @ZQuery(formatQuery)
  async template(@Query() q: z.infer<typeof formatQuery>, @Res() res: Response) {
    const example = [{ name: 'Mercado Bom Preço Ltda', tradeName: 'Bom Preço', type: 'PJ', document: '', phone: '3133334444', whatsapp: '31988887777', email: 'compras@exemplo.com', zipCode: '30110000', street: 'Rua das Flores', number: '100', district: 'Centro', city: 'Belo Horizonte', state: 'MG', creditLimit: 1500, paymentTermsDays: 28, status: 'ACTIVE' }];
    if (q.format === 'xlsx') return sendXlsx(res, 'modelo-clientes.xlsx', await toXlsx('Clientes', example, CUSTOMER_COLUMNS));
    sendCsv(res, 'modelo-clientes.csv', toCsv(example, CUSTOMER_COLUMNS));
  }

  /**
   * Importação de clientes (.xlsx ou .csv). Com CPF/CNPJ: atualiza se já existir, senão cria.
   * Sem documento: sempre cria. Limite de crédito e status exigem a permissão de crédito.
   */
  @Post('import')
  @Perms('customers.manage')
  @ZBody(importSchema)
  async import(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof importSchema>) {
    const rows = await rowsFromUpload(body, parseCsv);
    const canCredit = ctx.permissions.has('customers.credit');
    const results: { line: number; name?: string; status: 'created' | 'updated' | 'error'; message?: string }[] = [];
    for (const [i, r] of rows.entries()) {
      const line = i + 2;
      try {
        const docRaw = r.cpf_cnpj ?? r.documento;
        const opt = (v?: string, f: (x: string) => string = (x) => x) => (v ? f(v) : undefined); // coluna ausente/vazia = não mexe
        const raw: Record<string, unknown> = {
          type: r.tipo ? (r.tipo.toUpperCase() === 'PF' ? 'PF' : 'PJ') : docRaw ? (onlyDigits(docRaw).length === 11 ? 'PF' : 'PJ') : undefined,
          name: r.nome, tradeName: opt(r.fantasia), document: docRaw, stateRegistration: opt(r.inscricao_estadual),
          contactName: opt(r.contato), phone: opt(r.telefone, onlyDigits), whatsapp: opt(r.whatsapp, onlyDigits),
          email: opt(r.email), zipCode: opt(r.cep, onlyDigits), street: opt(r.logradouro), number: opt(r.numero),
          district: opt(r.bairro), city: opt(r.cidade), state: opt(r.uf, (x) => x.toUpperCase()),
          ...(canCredit && r.limite_credito ? { creditLimit: parseNumber(r.limite_credito) } : {}),
          ...(r.prazo_dias ? { paymentTermsDays: Number(parseNumber(r.prazo_dias)) } : {}),
          ...(canCredit && r.status ? { status: r.status.toUpperCase() } : {}),
        };
        const provided = Object.keys(raw).filter((k) => raw[k] !== undefined);
        const parsed = customerSchema.safeParse(raw);
        if (!parsed.success) throw new Error(parsed.error.issues.map((x) => `${x.path.join('.') || 'linha'}: ${x.message}`).join('; '));
        const full = parsed.data as any;
        // Atualização só altera as colunas preenchidas na planilha.
        const data: any = Object.fromEntries(Object.entries(full).filter(([k]) => provided.includes(k)));
        const existing = full.document ? await this.prisma.customer.findUnique({ where: { tenantId_document: { tenantId: ctx.tenantId, document: full.document } } }) : null;
        if (existing) {
          await this.prisma.customer.update({ where: { id: existing.id }, data });
          results.push({ line, name: full.name, status: 'updated' });
        } else {
          await this.prisma.customer.create({ data: { ...full, ...data, tenantId: ctx.tenantId } });
          results.push({ line, name: full.name, status: 'created' });
        }
      } catch (e: any) {
        results.push({ line, name: r.nome, status: 'error', message: e?.code === 'P2002' ? 'CPF/CNPJ duplicado' : e.message });
      }
    }
    await this.audit.log(ctx, 'customers.import', 'customer', null, { rows: rows.length, errors: results.filter((x) => x.status === 'error').length });
    return { total: rows.length, results };
  }

  @Get(':id')
  @Perms('customers.view')
  async get(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    const c = await this.prisma.customer.findFirst({ where: { id, tenantId: ctx.tenantId }, include: { priceList: { select: { id: true, name: true } } } });
    if (!c) throw new NotFound('Cliente');
    const [open, sales, settlements] = await Promise.all([
      this.prisma.accountReceivable.findMany({ where: { tenantId: ctx.tenantId, customerId: id, status: { in: ['OPEN', 'PARTIAL'] } }, orderBy: { dueDate: 'asc' } }),
      this.prisma.sale.findMany({ where: { tenantId: ctx.tenantId, customerId: id }, orderBy: { completedAt: 'desc' }, take: 30, select: { id: true, number: true, total: true, status: true, paymentStatus: true, completedAt: true } }),
      this.prisma.financialSettlement.findMany({
        where: { tenantId: ctx.tenantId, receivableId: { in: (await this.prisma.accountReceivable.findMany({ where: { tenantId: ctx.tenantId, customerId: id }, select: { id: true } })).map((r) => r.id) } },
        orderBy: { settledAt: 'desc' }, take: 30,
      }),
    ]);
    const openBalance = open.reduce((a, r) => a.plus(r.amount.minus(r.receivedAmount)), D(0));
    const overdue = open.filter((r) => r.dueDate < new Date()).reduce((a, r) => a.plus(r.amount.minus(r.receivedAmount)), D(0));
    const canSeeFull = ctx.permissions.has('customers.manage');
    return {
      ...c,
      document: canSeeFull ? c.document : maskDocument(c.document),
      summary: { openBalance: openBalance.toString(), overdue: overdue.toString(), availableCredit: D(c.creditLimit).minus(openBalance).toString() },
      openReceivables: open,
      sales,
      payments: settlements,
    };
  }

  private guardCredit(ctx: RequestContext, body: Partial<z.infer<typeof customerSchema>>) {
    if ((body.creditLimit !== undefined || body.status === 'BLOCKED') && !ctx.permissions.has('customers.credit')) {
      throw new Forbidden('Permissão necessária para alterar limite de crédito ou bloquear clientes');
    }
  }

  @Post()
  @Perms('customers.manage')
  @ZBody(customerSchema)
  async create(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof customerSchema>) {
    this.guardCredit(ctx, body);
    if (body.priceListId && !(await this.prisma.priceList.findFirst({ where: { id: body.priceListId, tenantId: ctx.tenantId } }))) throw new NotFound('Tabela de preços');
    const c = await this.prisma.customer.create({ data: { ...body, tenantId: ctx.tenantId } as any });
    await this.audit.log(ctx, 'customer.create', 'customer', c.id, { name: c.name });
    return c;
  }

  @Patch(':id')
  @Perms('customers.manage')
  @ZBody(customerSchema.partial())
  async update(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: Partial<z.infer<typeof customerSchema>>) {
    this.guardCredit(ctx, body);
    const c = await this.prisma.customer.findFirst({ where: { id, tenantId: ctx.tenantId } });
    if (!c) throw new NotFound('Cliente');
    if (body.priceListId && !(await this.prisma.priceList.findFirst({ where: { id: body.priceListId, tenantId: ctx.tenantId } }))) throw new NotFound('Tabela de preços');
    const r = await this.prisma.customer.update({ where: { id }, data: body as any });
    await this.audit.log(ctx, 'customer.update', 'customer', id, body);
    return r;
  }
}

@ApiTags('Fornecedores')
@Controller('suppliers')
export class SuppliersController {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  @Get()
  @Perms('suppliers.view')
  @ZQuery(zPage)
  async list(@Ctx() ctx: RequestContext, @Query() q: z.infer<typeof zPage>) {
    const where: Prisma.SupplierWhereInput = {
      tenantId: ctx.tenantId,
      ...(q.q ? { OR: [{ name: { contains: q.q, mode: 'insensitive' } }, { tradeName: { contains: q.q, mode: 'insensitive' } }, { document: { contains: onlyDigits(q.q) || q.q } }] } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.supplier.findMany({ where, orderBy: { name: 'asc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.supplier.count({ where }),
    ]);
    return { items, total, page: q.page, pageSize: q.pageSize };
  }

  @Get(':id')
  @Perms('suppliers.view')
  async get(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    const s = await this.prisma.supplier.findFirst({
      where: { id, tenantId: ctx.tenantId },
      include: {
        purchaseOrders: { orderBy: { createdAt: 'desc' }, take: 20, select: { id: true, number: true, status: true, itemsTotal: true, createdAt: true } },
        payables: { where: { status: { in: ['OPEN', 'PARTIAL'] } }, orderBy: { dueDate: 'asc' } },
      },
    });
    if (!s) throw new NotFound('Fornecedor');
    return s;
  }

  @Post()
  @Perms('suppliers.manage')
  @ZBody(supplierSchema)
  async create(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof supplierSchema>) {
    const s = await this.prisma.supplier.create({ data: { ...body, tenantId: ctx.tenantId } as any });
    await this.audit.log(ctx, 'supplier.create', 'supplier', s.id, { name: s.name });
    return s;
  }

  @Patch(':id')
  @Perms('suppliers.manage')
  @ZBody(supplierSchema.partial())
  async update(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: Partial<z.infer<typeof supplierSchema>>) {
    const s = await this.prisma.supplier.findFirst({ where: { id, tenantId: ctx.tenantId } });
    if (!s) throw new NotFound('Fornecedor');
    const r = await this.prisma.supplier.update({ where: { id }, data: body as any });
    await this.audit.log(ctx, 'supplier.update', 'supplier', id, body);
    return r;
  }
}
