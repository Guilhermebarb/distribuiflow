import { Body, Controller, HttpCode, Injectable, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service';
import { onlyDigits } from '../../common/br';
import { Ctx, Perms, RequestContext } from '../../common/context';
import { parseCsv } from '../../common/csv';
import { BusinessError } from '../../common/errors';
import { D } from '../../common/money';
import { headersOf, rowsFromUpload } from '../../common/xlsx';
import { ZBody } from '../../common/zod';
import { PrismaService } from '../../prisma/prisma.service';
import { parseNumber } from '../catalog/products.controller';
import { FinanceService } from '../finance/finance.service';
import { StockService } from '../stock/stock.service';

/**
 * Migração de outro sistema (planilhas exportadas): estoque inicial, fornecedores, fiado/contas a receber,
 * contas a pagar e cascos com clientes. Produtos e clientes usam os importadores de Produtos e Clientes.
 *  - "Qual coluna é qual": o cliente escolhe na tela; o mapping troca os nomes antes de ler.
 *  - dryRun: confere linha a linha sem gravar nada (para revisar antes de importar).
 *  - Cada linha é independente: as boas entram, as com problema voltam com o motivo.
 * Histórico de vendas NÃO é migrado (o saldo em aberto sim).
 */
const uploadBase = {
  file: z.string().max(7_000_000).optional(),
  csv: z.string().max(2_000_000).optional(),
  fileName: z.string().max(200).optional(),
  mapping: z.record(z.string().max(60), z.string().max(120)).nullish(),
  dryRun: z.boolean().default(false),
};
const uploadSchema = z.object(uploadBase).refine((v) => v.csv || v.file, 'Envie um arquivo .xlsx ou .csv');
const previewSchema = z.object({ file: uploadBase.file, csv: uploadBase.csv, fileName: uploadBase.fileName }).refine((v) => v.csv || v.file, 'Envie um arquivo .xlsx ou .csv');
type Upload = z.infer<typeof uploadSchema>;
type Row = Record<string, string>;
type Result = { line: number; status: 'ok' | 'error'; label?: string; message?: string };

const MIGRATION = 'MIGRATION';

/** Data da planilha: 31/12/2026, 2026-12-31 ou número de série do Excel. */
export function parseSheetDate(v?: string): Date | null {
  const s = String(v ?? '').trim();
  if (!s) return null;
  let m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/);
  if (m) {
    const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    const d = new Date(Date.UTC(y, Number(m[2]) - 1, Number(m[1]), 15));
    return d.getUTCDate() === Number(m[1]) ? d : null;
  }
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 15));
  if (/^\d{4,6}(\.\d+)?$/.test(s)) return new Date(Date.UTC(1899, 11, 30, 15) + Math.floor(Number(s)) * 86_400_000);
  return null;
}
const money = (v?: string) => {
  const n = parseNumber(v);
  if (n === undefined || !/^-?\d+(\.\d+)?$/.test(n)) return null;
  return D(n).toDecimalPlaces(2);
};

@Injectable()
export class MigrationService {
  constructor(private readonly prisma: PrismaService, private readonly stock: StockService, private readonly finance: FinanceService, private readonly audit: AuditService) {}

  /** Cabeçalhos e primeiras linhas, para a tela "qual coluna é qual". */
  async preview(input: z.infer<typeof previewSchema>) {
    const rows = await rowsFromUpload(input, parseCsv);
    return { headers: headersOf(rows), sample: rows.slice(0, 5), total: rows.length };
  }

  private async run(ctx: RequestContext, kind: string, input: Upload, handle: (r: Row, dry: boolean) => Promise<string>) {
    const rows = await rowsFromUpload(input, parseCsv);
    if (!rows.length) throw new BusinessError('EMPTY_FILE', 'A planilha não tem linhas.');
    const results: Result[] = [];
    for (const [i, r] of rows.entries()) {
      try {
        results.push({ line: i + 2, status: 'ok', label: await handle(r, input.dryRun) });
      } catch (e: any) {
        results.push({ line: i + 2, status: 'error', message: e?.message ?? String(e) });
      }
    }
    const ok = results.filter((r) => r.status === 'ok').length;
    if (!input.dryRun) await this.audit.log(ctx, `migration.${kind}`, 'tenant', ctx.tenantId, { rows: rows.length, ok, errors: rows.length - ok });
    return { dryRun: input.dryRun, total: rows.length, ok, errors: rows.length - ok, results };
  }

  private async customerOf(tx: Prisma.TransactionClient | PrismaService, tenantId: string, r: Row) {
    const doc = onlyDigits(r.cpf_cnpj ?? '');
    if (doc) {
      const c = await tx.customer.findFirst({ where: { tenantId, document: doc } });
      if (c) return c;
    }
    const phone = onlyDigits(r.telefone ?? r.whatsapp ?? '');
    if (phone.length >= 8) {
      const tail = phone.slice(-8);
      const c = await tx.customer.findFirst({ where: { tenantId, OR: [{ phone: { endsWith: tail } }, { whatsapp: { endsWith: tail } }] } });
      if (c) return c;
    }
    const name = (r.cliente ?? r.nome ?? '').trim();
    if (name) {
      const cs = await tx.customer.findMany({ where: { tenantId, name: { equals: name, mode: 'insensitive' } }, take: 2 });
      if (cs.length === 1) return cs[0];
      if (cs.length > 1) throw new Error(`há mais de um cliente chamado "${name}": informe CPF/CNPJ ou telefone`);
    }
    throw new Error(`cliente não encontrado (${name || doc || phone || 'sem nome'}): importe os clientes antes`);
  }

  private async supplierOf(tx: Prisma.TransactionClient | PrismaService, tenantId: string, r: Row) {
    const doc = onlyDigits(r.cpf_cnpj ?? '');
    if (doc) {
      const s = await tx.supplier.findFirst({ where: { tenantId, document: doc } });
      if (s) return s;
    }
    const name = (r.fornecedor ?? r.nome ?? '').trim();
    if (name) {
      const s = await tx.supplier.findFirst({ where: { tenantId, OR: [{ name: { equals: name, mode: 'insensitive' } }, { tradeName: { equals: name, mode: 'insensitive' } }] } });
      if (s) return s;
    }
    throw new Error(`fornecedor não encontrado (${name || doc || 'sem nome'}): importe os fornecedores antes`);
  }

  /** Estoque inicial: deixa o saldo igual ao da planilha (ajuste de entrada ou saída, fica no histórico). */
  stockImport(ctx: RequestContext, input: Upload) {
    return this.run(ctx, 'stock', input, async (r, dry) => {
      const sku = (r.sku ?? '').trim();
      const ean = onlyDigits(r.codigo_barras ?? '');
      const qty = parseNumber(r.quantidade ?? r.estoque ?? r.estoque_atual);
      if (!sku && !ean) throw new Error('informe o código (sku) ou o código de barras');
      if (qty === undefined || !/^-?\d+(\.\d+)?$/.test(qty)) throw new Error('quantidade inválida');
      if (D(qty).isNegative()) throw new Error('quantidade negativa');
      return this.prisma.tx(async (tx) => {
        const p = sku
          ? await tx.product.findUnique({ where: { tenantId_sku: { tenantId: ctx.tenantId, sku } } })
          : (await tx.productBarcode.findFirst({ where: { tenantId: ctx.tenantId, code: ean }, include: { product: true } }))?.product;
        if (!p) throw new Error(`produto não encontrado (${sku || ean}): importe os produtos antes`);
        if (p.isKit) throw new Error('kit/combo não tem estoque próprio');
        const cur = await this.stock.balanceOf(tx, ctx.tenantId, p.id);
        const delta = D(qty).minus(cur);
        if (!dry && !delta.isZero()) {
          await this.stock.move(tx, ctx, { productId: p.id, type: delta.gt(0) ? 'ADJUSTMENT_IN' : 'ADJUSTMENT_OUT', quantity: delta.toString(), unitCost: p.costPrice, originType: MIGRATION, reason: 'Migração: estoque inicial' });
        }
        return `${p.description}: ${cur.toString()} → ${D(qty).toString()}`;
      });
    });
  }

  suppliersImport(ctx: RequestContext, input: Upload) {
    return this.run(ctx, 'suppliers', input, async (r, dry) => {
      const name = (r.nome ?? r.fornecedor ?? '').trim();
      if (name.length < 2) throw new Error('nome do fornecedor é obrigatório');
      const doc = onlyDigits(r.cpf_cnpj ?? '');
      if (doc && doc.length !== 11 && doc.length !== 14) throw new Error('CPF/CNPJ inválido');
      const data = {
        name: name.slice(0, 120), tradeName: r.fantasia?.trim() || null, document: doc || null,
        phone: onlyDigits(r.telefone ?? '') || null, email: r.email?.trim() || null,
      };
      const existing = doc ? await this.prisma.supplier.findFirst({ where: { tenantId: ctx.tenantId, document: doc } })
        : await this.prisma.supplier.findFirst({ where: { tenantId: ctx.tenantId, name: { equals: name, mode: 'insensitive' } } });
      if (!dry) {
        if (existing) await this.prisma.supplier.update({ where: { id: existing.id }, data });
        else await this.prisma.supplier.create({ data: { tenantId: ctx.tenantId, ...data } });
      }
      return `${name} (${existing ? 'atualizado' : 'novo'})`;
    });
  }

  /** Fiado e outros valores que os clientes já deviam no sistema antigo (contas a receber em aberto). */
  receivablesImport(ctx: RequestContext, input: Upload) {
    return this.run(ctx, 'receivables', input, async (r, dry) => {
      const amount = money(r.valor);
      if (!amount || amount.lte(0)) throw new Error('valor inválido');
      const due = parseSheetDate(r.vencimento) ?? new Date();
      return this.prisma.tx(async (tx) => {
        const c = await this.customerOf(tx, ctx.tenantId, r);
        if (!dry) {
          await this.finance.createReceivables(tx, ctx, { customerId: c.id, description: (r.descricao?.trim() || 'Saldo anterior (migração)').slice(0, 200) }, { total: amount, installments: 1, firstDueDate: due, intervalDays: 30 } as any);
        }
        return `${c.name}: R$ ${amount.toFixed(2)} vence ${due.toISOString().slice(0, 10)}`;
      });
    });
  }

  /** Contas a pagar em aberto do sistema antigo. */
  payablesImport(ctx: RequestContext, input: Upload) {
    return this.run(ctx, 'payables', input, async (r, dry) => {
      const amount = money(r.valor);
      if (!amount || amount.lte(0)) throw new Error('valor inválido');
      const due = parseSheetDate(r.vencimento);
      if (!due) throw new Error('vencimento inválido (use 31/12/2026)');
      return this.prisma.tx(async (tx) => {
        const s = (r.fornecedor ?? r.nome ?? r.cpf_cnpj) ? await this.supplierOf(tx, ctx.tenantId, r) : null;
        if (!dry) {
          await this.finance.createPayables(tx, ctx, { supplierId: s?.id ?? null, description: (r.descricao?.trim() || 'Conta anterior (migração)').slice(0, 200), documentNumber: r.documento?.trim() || null }, { total: amount, installments: 1, firstDueDate: due, intervalDays: 30 } as any);
        }
        return `${s?.name ?? 'sem fornecedor'}: R$ ${amount.toFixed(2)} vence ${due.toISOString().slice(0, 10)}`;
      });
    });
  }

  /** Cascos que cada cliente já tinha no sistema antigo (saldo de vasilhames). */
  containersImport(ctx: RequestContext, input: Upload) {
    return this.run(ctx, 'containers', input, async (r, dry) => {
      const name = (r.vasilhame ?? '').trim();
      if (!name) throw new Error('informe o vasilhame (ex.: Garrafa 600ml)');
      const qty = parseNumber(r.quantidade);
      if (qty === undefined || !/^\d+(\.\d+)?$/.test(qty) || D(qty).lte(0)) throw new Error('quantidade inválida');
      return this.prisma.tx(async (tx) => {
        const t = await tx.containerType.findFirst({ where: { tenantId: ctx.tenantId, name: { equals: name, mode: 'insensitive' } } });
        if (!t) throw new Error(`vasilhame "${name}" não cadastrado (Vasilhames › Vasilhames e produtos)`);
        const c = await this.customerOf(tx, ctx.tenantId, r);
        if (!dry) {
          await tx.containerMovement.create({ data: { tenantId: ctx.tenantId, customerId: c.id, containerTypeId: t.id, type: 'ADJUST', quantity: D(qty).toDecimalPlaces(3), userId: ctx.userId, note: 'Saldo anterior (migração)' } });
        }
        return `${c.name}: ${D(qty).toString()} ${t.name}`;
      });
    });
  }
}

@ApiTags('Migração')
@Controller('migration')
export class MigrationController {
  constructor(private readonly svc: MigrationService) {}

  @Post('preview')
  @Perms('settings.manage')
  @HttpCode(200)
  @ZBody(previewSchema)
  preview(@Body() body: z.infer<typeof previewSchema>) { return this.svc.preview(body); }

  @Post('stock')
  @Perms('settings.manage')
  @HttpCode(200)
  @ZBody(uploadSchema)
  stock(@Ctx() ctx: RequestContext, @Body() body: Upload) { return this.svc.stockImport(ctx, body); }

  @Post('suppliers')
  @Perms('settings.manage')
  @HttpCode(200)
  @ZBody(uploadSchema)
  suppliers(@Ctx() ctx: RequestContext, @Body() body: Upload) { return this.svc.suppliersImport(ctx, body); }

  @Post('receivables')
  @Perms('settings.manage')
  @HttpCode(200)
  @ZBody(uploadSchema)
  receivables(@Ctx() ctx: RequestContext, @Body() body: Upload) { return this.svc.receivablesImport(ctx, body); }

  @Post('payables')
  @Perms('settings.manage')
  @HttpCode(200)
  @ZBody(uploadSchema)
  payables(@Ctx() ctx: RequestContext, @Body() body: Upload) { return this.svc.payablesImport(ctx, body); }

  @Post('containers')
  @Perms('settings.manage')
  @HttpCode(200)
  @ZBody(uploadSchema)
  containers(@Ctx() ctx: RequestContext, @Body() body: Upload) { return this.svc.containersImport(ctx, body); }
}
