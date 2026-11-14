import { XMLParser } from 'fast-xml-parser';
import { onlyDigits } from '../../common/br';
import { BusinessError } from '../../common/errors';
import { PrismaService, Tx } from '../../prisma/prisma.service';
import { learnFromNfe } from '../catalog/barcode-info';

/**
 * NF-e de fornecedor (XML): leitura e associação dos itens aos produtos da empresa.
 * Usada pela importação manual e pelas notas recebidas automaticamente da SEFAZ.
 * Ordem de associação: vínculo já aprendido com o fornecedor → código de barras (EAN) → SKU.
 */
export interface NfeItem {
  index: number; code: string; ean: string; description: string; ncm: string; cest?: string; unit: string;
  quantity: string; unitPrice: string; total: string;
  match: null | { productId: string; description: string; by: 'VINCULO' | 'EAN' | 'SKU'; unitCode: string; baseUnit: string; units: { code: string; factor: string }[] };
}
export interface ParsedNfe {
  accessKey: string; number: string; series: string; issuedAt: string;
  emitter: { document: string; name: string; tradeName?: string; ie?: string; city?: string; state?: string };
  recipientDocument: string;
  total: string;
  installments: { number: string; dueDate: string; amount: string }[];
  items: Omit<NfeItem, 'match'>[];
}

const arr = <T>(v: T | T[] | undefined | null): T[] => (Array.isArray(v) ? v : v == null ? [] : [v]);

export function parseNfeXml(xml: string): ParsedNfe {
  // parseTagValue=false: CNPJ, EAN e chaves preservam zeros à esquerda (são códigos, não números).
  const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@', processEntities: false, parseTagValue: false, parseAttributeValue: false });
  let doc: any;
  try { doc = parser.parse(xml); } catch { throw new BusinessError('XML_INVALID', 'XML malformado'); }
  const inf = doc?.nfeProc?.NFe?.infNFe ?? doc?.NFe?.infNFe;
  if (!inf) throw new BusinessError('XML_NOT_NFE', 'Estrutura de NF-e não encontrada (infNFe)');
  const accessKey = String(inf['@Id'] ?? '').replace(/^NFe/, '');
  if (!/^\d{44}$/.test(accessKey)) throw new BusinessError('XML_ACCESS_KEY', 'Chave de acesso inválida');
  const dets = arr(inf.det);
  if (!dets.length) throw new BusinessError('XML_NO_ITEMS', 'NF-e sem itens');
  return {
    accessKey,
    number: String(inf.ide?.nNF ?? ''), series: String(inf.ide?.serie ?? ''), issuedAt: String(inf.ide?.dhEmi ?? inf.ide?.dEmi ?? ''),
    emitter: {
      document: onlyDigits(String(inf.emit?.CNPJ ?? inf.emit?.CPF ?? '')), name: String(inf.emit?.xNome ?? ''),
      tradeName: inf.emit?.xFant ? String(inf.emit.xFant) : undefined, ie: inf.emit?.IE ? String(inf.emit.IE) : undefined,
      city: inf.emit?.enderEmit?.xMun ? String(inf.emit.enderEmit.xMun) : undefined, state: inf.emit?.enderEmit?.UF ? String(inf.emit.enderEmit.UF) : undefined,
    },
    recipientDocument: onlyDigits(String(inf.dest?.CNPJ ?? inf.dest?.CPF ?? '')),
    total: String(inf.total?.ICMSTot?.vNF ?? ''),
    installments: arr(inf.cobr?.dup).map((d: any) => ({ number: String(d.nDup ?? ''), dueDate: String(d.dVenc ?? ''), amount: String(d.vDup ?? '') })),
    items: dets.map((d: any, i: number) => {
      const p = d.prod ?? {};
      return {
        index: i, code: String(p.cProd ?? ''), ean: String(p.cEAN ?? '').trim(), description: String(p.xProd ?? ''), ncm: String(p.NCM ?? ''), cest: String(p.CEST ?? ''),
        unit: String(p.uCom ?? '').toUpperCase(), quantity: String(p.qCom ?? ''), unitPrice: String(p.vUnCom ?? ''), total: String(p.vProd ?? ''),
      };
    }),
  };
}

/** Associa cada item a um produto da empresa (sem gravar nada). */
export async function matchNfeItems(db: PrismaService | Tx, tenantId: string, parsed: ParsedNfe, supplierId: string | null): Promise<NfeItem[]> {
  const links = supplierId ? await db.supplierProductLink.findMany({ where: { tenantId, supplierId, supplierCode: { in: parsed.items.map((i) => i.code) } } }) : [];
  const out: NfeItem[] = [];
  for (const it of parsed.items) {
    let productId: string | null = null;
    let by: 'VINCULO' | 'EAN' | 'SKU' | null = null;
    let unitCode: string | null = null;
    const link = links.find((l) => l.supplierCode === it.code);
    if (link) { productId = link.productId; by = 'VINCULO'; unitCode = link.unitCode; }
    if (!productId && it.ean && it.ean !== 'SEM GTIN') {
      const bc = await db.productBarcode.findUnique({ where: { tenantId_code: { tenantId, code: it.ean } }, include: { unit: true } });
      if (bc) { productId = bc.productId; by = 'EAN'; unitCode = bc.unit?.code ?? null; }
    }
    if (!productId && it.code) {
      const bySku = await db.product.findUnique({ where: { tenantId_sku: { tenantId, sku: it.code } } });
      if (bySku) { productId = bySku.id; by = 'SKU'; }
    }
    let match: NfeItem['match'] = null;
    if (productId && by) {
      const prod = await db.product.findFirst({ where: { id: productId, tenantId }, include: { units: { where: { active: true, forPurchase: true } } } });
      if (prod) {
        const units = prod.units.map((u) => ({ code: u.code, factor: u.factor.toString() }));
        // Embalagem: a do vínculo/código de barras; senão a de mesmo nome da nota (CX, UN, FD…); senão a unidade base.
        const chosen = (unitCode && units.find((u) => u.code === unitCode)?.code) || units.find((u) => u.code === it.unit)?.code || prod.baseUnit;
        match = { productId: prod.id, description: prod.description, by, unitCode: chosen, baseUnit: prod.baseUnit, units };
      }
    }
    out.push({ ...it, match });
  }
  return out;
}

/** Leitura completa: valida o destinatário e identifica o fornecedor. */
export async function analyzeNfe(db: PrismaService | Tx, tenantId: string, xml: string) {
  const parsed = parseNfeXml(xml);
  const company = await db.company.findUnique({ where: { tenantId } });
  if (!company?.document || onlyDigits(company.document) !== parsed.recipientDocument) {
    throw new BusinessError('XML_WRONG_RECIPIENT', 'O destinatário da NF-e não corresponde ao CNPJ da empresa');
  }
  const supplier = parsed.emitter.document ? await db.supplier.findUnique({ where: { tenantId_document: { tenantId, document: parsed.emitter.document } } }) : null;
  const items = await matchNfeItems(db, tenantId, parsed, supplier?.id ?? null);
  return { parsed, supplier, items };
}

/** Grava a nota analisada (idempotente pela chave). Devolve se já existia. */
export async function storeNfeImport(db: PrismaService | Tx, tenantId: string, xml: string, parsed: ParsedNfe, supplierId: string | null) {
  try {
    await db.supplierInvoiceImport.create({ data: { tenantId, accessKey: parsed.accessKey, supplierId, parsed: parsed as any, xml } });
    // A nota ensina o NCM/CEST de cada código de barras (ajuda o cadastro de produtos de todas as empresas).
    await learnFromNfe(db, parsed.items).catch(() => undefined);
    return { duplicate: false };
  } catch (e: any) {
    if (e?.code !== 'P2002') throw e;
    // Importada antes do arquivamento do XML: guarda o arquivo agora (para o contador).
    await db.supplierInvoiceImport.updateMany({ where: { tenantId, accessKey: parsed.accessKey, xml: null }, data: { xml } });
    return { duplicate: true };
  }
}
