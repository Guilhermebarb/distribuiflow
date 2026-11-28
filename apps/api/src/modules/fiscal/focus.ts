import { BusinessError } from '../../common/errors';
import { D } from '../../common/money';

/**
 * Integração com a Focus NFe (https://doc.focusnfe.com.br), API v2.
 *  - Autenticação HTTP Basic: token da EMPRESA como usuário e senha vazia.
 *  - Homologação e produção usam tokens e endereços diferentes.
 *  - NFC-e é síncrona (201 = processada); NF-e é assíncrona (202 + consulta).
 *
 * O DistribuiFlow NÃO decide tributação: CFOP, origem e CST/CSOSN vêm da parametrização fiscal
 * preenchida com o contador (Configurações › Fiscal). Sem ela, a emissão é bloqueada.
 */
export type FocusEnv = 'SANDBOX' | 'PRODUCTION';
export const FOCUS_BASE: Record<FocusEnv, string> = {
  SANDBOX: 'https://homologacao.focusnfe.com.br/v2',
  PRODUCTION: 'https://api.focusnfe.com.br/v2',
};

/** Parametrização tributária padrão (definida pelo contador). */
export interface FiscalRules {
  naturezaOperacao?: string;
  cfopNfce?: string;
  cfopNfe?: string;
  icmsOrigem?: string;
  icmsSituacaoTributaria?: string;
  pisSituacaoTributaria?: string;
  cofinsSituacaoTributaria?: string;
}

/** Dados fiscais do produto (ver productFiscalSchema no cadastro de produtos). */
export interface ProductFiscal {
  cfopNfce?: string | null;
  cfopNfe?: string | null;
  icmsSituacaoTributaria?: string | null;
  anp?: {
    codigo: string; descricao: string;
    percentualGlp?: string | null; percentualGasNaturalNacional?: string | null; percentualGasNaturalImportado?: string | null;
    valorPartida?: string | null; kgPorUnidade?: string | null;
  } | null;
}
export const GLP_ANP = '210203001';
const fiscalOf = (v: unknown): ProductFiscal => (v && typeof v === 'object' ? (v as ProductFiscal) : {});

export function missingRules(r: FiscalRules | null | undefined, type: 'NFE' | 'NFCE') {
  const need: [keyof FiscalRules, string][] = [
    ['naturezaOperacao', 'Natureza da operação'],
    [type === 'NFCE' ? 'cfopNfce' : 'cfopNfe', type === 'NFCE' ? 'CFOP da NFC-e' : 'CFOP da NF-e'],
    ['icmsOrigem', 'Origem da mercadoria (ICMS)'],
    ['icmsSituacaoTributaria', 'CST/CSOSN do ICMS'],
  ];
  return need.filter(([k]) => !r?.[k]).map(([, l]) => l);
}

export interface FocusResult {
  status: string; // autorizado | erro_autorizacao | processando_autorizacao | cancelado | denegado ...
  status_sefaz?: string;
  mensagem_sefaz?: string;
  chave_nfe?: string;
  numero?: string | number;
  serie?: string | number;
  protocolo?: string;
  caminho_xml_nota_fiscal?: string;
  caminho_danfe?: string;
  qrcode_url?: string;
  codigo?: string;
  mensagem?: string;
  erros?: { codigo?: string; mensagem?: string; campo?: string }[];
}

export class FocusClient {
  static fetchImpl: typeof fetch = (...a) => fetch(...a);
  constructor(readonly env: FocusEnv, private readonly token: string) {}

  /** Endereço público dos arquivos (XML/DANFE) devolvidos como caminhos relativos. */
  fileUrl(path?: string | null) {
    if (!path) return null;
    if (/^https?:\/\//.test(path)) return path;
    return FOCUS_BASE[this.env].replace(/\/v2$/, '') + path;
  }

  async request<T = FocusResult>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<{ status: number; data: T }> {
    let res: Response;
    try {
      res = await FocusClient.fetchImpl(`${FOCUS_BASE[this.env]}${path}`, {
        method,
        headers: { Authorization: `Basic ${Buffer.from(`${this.token}:`).toString('base64')}`, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(60_000),
      });
    } catch {
      throw new Error('FOCUS_UNAVAILABLE');
    }
    const text = await res.text();
    let data: any = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = { mensagem: text.slice(0, 300) }; }
    if (res.status === 401 || res.status === 403) {
      throw new BusinessError('FOCUS_UNAUTHORIZED', 'Token da Focus NFe inválido para este ambiente (homologação x produção) ou empresa não habilitada.');
    }
    if (res.status === 429) throw new BusinessError('FOCUS_RATE_LIMIT', 'Limite de requisições da Focus NFe atingido. Aguarde um minuto.');
    return { status: res.status, data };
  }

  /** GET que devolve o corpo como texto e os cabeçalhos (XML de notas recebidas; paginação por versão). */
  async getRaw(path: string): Promise<{ status: number; text: string; headers: Headers }> {
    let res: Response;
    try {
      res = await FocusClient.fetchImpl(`${FOCUS_BASE[this.env]}${path}`, {
        method: 'GET',
        headers: { Authorization: `Basic ${Buffer.from(`${this.token}:`).toString('base64')}`, Accept: 'application/json, application/xml' },
        signal: AbortSignal.timeout(60_000),
      });
    } catch {
      throw new Error('FOCUS_UNAVAILABLE');
    }
    if (res.status === 401 || res.status === 403) {
      throw new BusinessError('FOCUS_UNAUTHORIZED', 'Token da Focus NFe inválido para este ambiente (homologação x produção) ou empresa não habilitada.');
    }
    if (res.status === 429) throw new BusinessError('FOCUS_RATE_LIMIT', 'Limite de requisições da Focus NFe atingido. Aguarde um minuto.');
    return { status: res.status, text: await res.text(), headers: res.headers };
  }

  /** Valida o token: consulta uma referência inexistente (404 = autenticado). */
  async check() {
    await this.request('GET', `/nfce/verificacao-distribuiflow-${Date.now()}`);
  }

  issue(type: 'NFE' | 'NFCE', ref: string, payload: unknown) {
    return this.request('POST', `/${type === 'NFE' ? 'nfe' : 'nfce'}?ref=${encodeURIComponent(ref)}`, payload);
  }

  get(type: 'NFE' | 'NFCE', ref: string) {
    return this.request('GET', `/${type === 'NFE' ? 'nfe' : 'nfce'}/${encodeURIComponent(ref)}`);
  }

  cancel(type: 'NFE' | 'NFCE', ref: string, justificativa: string) {
    return this.request('DELETE', `/${type === 'NFE' ? 'nfe' : 'nfce'}/${encodeURIComponent(ref)}`, { justificativa });
  }
}

/** Data/hora no fuso de Brasília no formato aceito pela Focus (ISO 8601 com offset). */
export function nowBrasilia(d = new Date()) {
  const local = new Date(d.getTime() - 3 * 3600_000).toISOString().slice(0, 19);
  return `${local}-03:00`;
}

/** Tabela de meios de pagamento da NF-e/NFC-e (campo tPag). */
export const PAYMENT_CODES: Record<string, string> = {
  CASH: '01', CREDIT_CARD: '03', DEBIT_CARD: '04', STORE_CREDIT: '05', PIX: '17', BANK_TRANSFER: '18', BOLETO: '15',
};

const digits = (v?: string | null) => (v ?? '').replace(/\D/g, '');
const n2 = (v: any) => D(v).toFixed(2);

interface BuildInput {
  type: 'NFE' | 'NFCE';
  rules: FiscalRules;
  company: { document: string | null; stateRegistration?: string | null; state?: string | null };
  sale: { total: any; deliveryFee: any; serviceFee?: any; creditTotal?: any; items: { productId: string; description: string; unitCode: string; quantity: any; unitPrice: any; discount: any; total: any }[]; payments: { methodCode: string; amount: any; status: string }[] };
  products: Map<string, { ncm: string | null; cest: string | null; sku?: string | null; description?: string | null; fiscalData?: unknown }>;
  customer?: { type?: string; name: string; document: string | null; stateRegistration: string | null; email: string | null; phone?: string | null; street: string | null; number: string | null; district: string | null; city: string | null; state: string | null; zipCode: string | null } | null;
}

/**
 * Monta o JSON da Focus a partir da venda. Lança BusinessError com a lista do que falta
 * (NCM, CNPJ, parametrização, dados do destinatário) em vez de emitir algo incorreto.
 */
export function buildFocusPayload(i: BuildInput) {
  const problems: string[] = [];
  const cnpj = digits(i.company.document);
  if (cnpj.length !== 14) problems.push('CNPJ da empresa (Configurações › Empresa)');
  const missing = missingRules(i.rules, i.type);
  if (missing.length) problems.push(`Parametrização fiscal: ${missing.join(', ')} (Configurações › Fiscal, com o contador)`);
  const noNcm = i.sale.items.filter((it) => !digits(i.products.get(it.productId)?.ncm));
  if (noNcm.length) problems.push(`NCM nos produtos: ${noNcm.map((x) => x.description).slice(0, 5).join(', ')}`);
  // Gás de cozinha (GLP, NCM 2711): a SEFAZ exige o grupo de combustível (código ANP 210203001, percentuais e
  // valor de partida). Sem esses dados no produto, não emite (melhor do que nota rejeitada).
  for (const it of i.sale.items) {
    const p = i.products.get(it.productId);
    const anp = fiscalOf(p?.fiscalData).anp;
    if (!digits(p?.ncm).startsWith('2711') && !anp) continue;
    if (!anp?.codigo) { problems.push(`Dados da ANP no produto "${it.description}" (Produtos › Fiscal, com o contador)`); continue; }
    if (anp.codigo === GLP_ANP) {
      if (anp.valorPartida == null || anp.valorPartida === '') problems.push(`Valor de partida do GLP no produto "${it.description}" (Produtos › Fiscal, com o contador)`);
      const pct = D(anp.percentualGlp ?? 0).plus(anp.percentualGasNaturalNacional ?? 0).plus(anp.percentualGasNaturalImportado ?? 0);
      if (!pct.equals(100)) problems.push(`Percentuais do gás no produto "${it.description}" devem somar 100% (hoje: ${pct.toString()}%)`);
    }
    if (!/^[A-Z]{2}$/.test(String(i.company.state ?? ''))) problems.push('UF da empresa (Configurações › Empresa), usada na nota de combustível');
  }

  // Desconto total (itens + venda) rateado proporcionalmente; o último item absorve o arredondamento.
  const gross = i.sale.items.map((it) => D(it.quantity).times(it.unitPrice).toDecimalPlaces(2));
  const grossSum = gross.reduce((a, b) => a.plus(b), D(0));
  const productsTotal = D(i.sale.total).minus(i.sale.deliveryFee ?? 0).minus(i.sale.serviceFee ?? 0);
  const discountTotal = grossSum.minus(productsTotal);
  if (discountTotal.isNegative()) problems.push('Total da venda maior que a soma dos itens (acréscimos não suportados)');
  let allocated = D(0);
  // Taxa de entrega rateada pelos itens (o último absorve o arredondamento):
  //  - NF-e: frete do emitente (modFrete 0), campo valor_frete;
  //  - NFC-e: a nota de consumidor só aceita "sem frete" (modFrete 9) → entra como outras despesas acessórias.
  // Confirme o tratamento com o contador e valide em homologação.
  const fee = D(i.sale.deliveryFee ?? 0);
  let feeAllocated = D(0);
  // Taxa de serviço (comandas): outras despesas acessórias, nos dois modelos.
  const svc = D(i.sale.serviceFee ?? 0);
  let svcAllocated = D(0);
  const items = i.sale.items.map((it, idx) => {
    const p = i.products.get(it.productId);
    const last = idx === i.sale.items.length - 1;
    const disc = last ? discountTotal.minus(allocated) : grossSum.isZero() ? D(0) : discountTotal.times(gross[idx]).dividedBy(grossSum).toDecimalPlaces(2);
    allocated = allocated.plus(disc);
    const itemFee = !fee.gt(0) ? D(0) : last ? fee.minus(feeAllocated) : grossSum.isZero() ? D(0) : fee.times(gross[idx]).dividedBy(grossSum).toDecimalPlaces(2);
    feeAllocated = feeAllocated.plus(itemFee);
    const itemSvc = !svc.gt(0) ? D(0) : last ? svc.minus(svcAllocated) : grossSum.isZero() ? D(0) : svc.times(gross[idx]).dividedBy(grossSum).toDecimalPlaces(2);
    svcAllocated = svcAllocated.plus(itemSvc);
    const outras = (i.type === 'NFE' ? D(0) : itemFee).plus(itemSvc);
    const qty = D(it.quantity).toFixed(4);
    const fx = fiscalOf(p?.fiscalData);
    const anp = fx.anp;
    // Combustível: unidade tributável em kg quando o produto informa os quilos por unidade (botijão P13 = 13 kg).
    const kg = anp?.kgPorUnidade && D(anp.kgPorUnidade).gt(0) ? D(anp.kgPorUnidade) : null;
    const trib = kg
      ? { unidade_tributavel: 'KG', quantidade_tributavel: D(it.quantity).times(kg).toFixed(4), valor_unitario_tributavel: D(it.unitPrice).dividedBy(kg).toFixed(10) }
      : { unidade_tributavel: it.unitCode.slice(0, 6), quantidade_tributavel: qty, valor_unitario_tributavel: D(it.unitPrice).toFixed(4) };
    const comb = anp?.codigo ? {
      combustivel_codigo_anp: anp.codigo,
      combustivel_descricao_anp: anp.descricao.slice(0, 95),
      combustivel_sigla_uf: String(i.company.state ?? '').toUpperCase(),
      ...(anp.codigo === GLP_ANP ? {
        combustivel_percentual_glp: D(anp.percentualGlp ?? 0).toFixed(4),
        combustivel_percentual_gas_natural_nacional: D(anp.percentualGasNaturalNacional ?? 0).toFixed(4),
        combustivel_percentual_gas_natural_importado: D(anp.percentualGasNaturalImportado ?? 0).toFixed(4),
        combustivel_valor_partida: D(anp.valorPartida ?? 0).toFixed(2),
      } : {}),
    } : {};
    return {
      numero_item: idx + 1,
      codigo_produto: (p?.sku || it.productId).slice(0, 60),
      descricao: it.description.slice(0, 120),
      codigo_ncm: digits(p?.ncm),
      ...(digits(p?.cest) ? { cest: digits(p?.cest) } : {}),
      cfop: (i.type === 'NFCE' ? fx.cfopNfce : fx.cfopNfe) || (i.type === 'NFCE' ? i.rules.cfopNfce : i.rules.cfopNfe),
      unidade_comercial: it.unitCode.slice(0, 6),
      quantidade_comercial: qty,
      valor_unitario_comercial: D(it.unitPrice).toFixed(4),
      ...trib,
      valor_bruto: gross[idx].toFixed(2),
      ...(disc.gt(0) ? { valor_desconto: disc.toFixed(2) } : {}),
      ...(i.type === 'NFE' && itemFee.gt(0) ? { valor_frete: itemFee.toFixed(2) } : {}),
      ...(outras.gt(0) ? { valor_outras_despesas: outras.toFixed(2) } : {}),
      icms_origem: i.rules.icmsOrigem,
      icms_situacao_tributaria: fx.icmsSituacaoTributaria || i.rules.icmsSituacaoTributaria,
      ...(i.rules.pisSituacaoTributaria ? { pis_situacao_tributaria: i.rules.pisSituacaoTributaria } : {}),
      ...(i.rules.cofinsSituacaoTributaria ? { cofins_situacao_tributaria: i.rules.cofinsSituacaoTributaria } : {}),
      ...comb,
    };
  });

  const paid = i.sale.payments.filter((p) => p.status === 'CONFIRMED');
  const formas = paid.map((p) => ({ forma_pagamento: PAYMENT_CODES[p.methodCode] ?? '99', valor_pagamento: n2(p.amount) }));
  if (D(i.sale.creditTotal ?? 0).gt(0)) formas.push({ forma_pagamento: '05', valor_pagamento: n2(i.sale.creditTotal) });
  if (!formas.length) formas.push({ forma_pagamento: '90', valor_pagamento: '0.00' });

  const c = i.customer;
  const cdoc = digits(c?.document);
  const base: Record<string, unknown> = {
    cnpj_emitente: cnpj,
    natureza_operacao: i.rules.naturezaOperacao,
    data_emissao: nowBrasilia(),
    modalidade_frete: i.type === 'NFE' && fee.gt(0) ? '0' : '9',
    local_destino: '1',
    items,
    formas_pagamento: formas,
  };

  if (i.type === 'NFCE') {
    base.presenca_comprador = '1';
    if (cdoc.length === 11) Object.assign(base, { cpf_destinatario: cdoc, nome_destinatario: c!.name.slice(0, 60) });
    else if (cdoc.length === 14) Object.assign(base, { cnpj_destinatario: cdoc, nome_destinatario: c!.name.slice(0, 60) });
  } else {
    base.tipo_documento = '1';
    base.finalidade_emissao = '1';
    base.presenca_comprador = '1';
    if (!c) problems.push('NF-e exige cliente identificado');
    else {
      if (cdoc.length !== 11 && cdoc.length !== 14) problems.push('CPF/CNPJ do cliente');
      for (const [k, l] of [['street', 'logradouro'], ['number', 'número'], ['district', 'bairro'], ['city', 'município'], ['state', 'UF'], ['zipCode', 'CEP']] as const) {
        if (!c[k]) problems.push(`Endereço do cliente: ${l}`);
      }
      const ie = digits(c.stateRegistration);
      Object.assign(base, {
        ...(cdoc.length === 14 ? { cnpj_destinatario: cdoc } : { cpf_destinatario: cdoc }),
        nome_destinatario: c.name.slice(0, 60),
        // 1 = contribuinte com IE; 9 = não contribuinte. Isento (2) deve ser tratado com o contador.
        indicador_inscricao_estadual_destinatario: ie ? '1' : '9',
        ...(ie ? { inscricao_estadual_destinatario: ie } : {}),
        logradouro_destinatario: c.street, numero_destinatario: c.number, bairro_destinatario: c.district,
        municipio_destinatario: c.city, uf_destinatario: c.state, cep_destinatario: digits(c.zipCode),
        ...(c.email ? { email_destinatario: c.email } : {}),
      });
    }
  }
  if (problems.length) throw new BusinessError('FISCAL_DATA_MISSING', `Faltam dados para emitir: ${problems.join('; ')}.`, { problems });
  return base;
}

/** Converte a resposta da Focus no status interno. */
export function mapFocusStatus(r: FocusResult): 'AUTHORIZED' | 'REJECTED' | 'PENDING' | 'CANCELLED' {
  switch (r.status) {
    case 'autorizado': return 'AUTHORIZED';
    case 'cancelado': return 'CANCELLED';
    case 'processando_autorizacao': return 'PENDING';
    default: return 'REJECTED'; // erro_autorizacao, denegado, requisicao_invalida…
  }
}

export function focusMessage(r: FocusResult) {
  if (r.mensagem_sefaz) return `${r.status_sefaz ? `${r.status_sefaz} - ` : ''}${r.mensagem_sefaz}`;
  if (r.erros?.length) return r.erros.map((e) => [e.campo, e.mensagem].filter(Boolean).join(': ')).join('; ');
  return r.mensagem ?? r.status ?? 'Sem mensagem';
}
