import { Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { AuditService } from '../../common/audit.service';
import { RequestContext } from '../../common/context';
import { BusinessError } from '../../common/errors';
import { PrismaService } from '../../prisma/prisma.service';
import { decryptSecret, encryptSecret } from '../auth/totp';
import { todayBR } from '../payments/asaas.service';
import { FocusClient } from './focus';

/**
 * Cadastro automático da empresa emitente na Focus NFe, usando o token de REVENDA da plataforma
 * (conta Focus do DistribuiFlow). API de Empresas: https://doc.focusnfe.com.br/reference/criar_empresa
 *  - Opera só no endereço de produção (api.focusnfe.com.br), inclusive para empresas que vão emitir em homologação.
 *  - O certificado A1 (arquivo e senha) é repassado à Focus e NUNCA gravado no DistribuiFlow.
 *  - A Focus devolve os tokens de homologação e produção da empresa; ficam cifrados aqui.
 */
export const FOCUS_PLATFORM_KEY = 'focus';
export const FOCUS = 'focusnfe';

export interface FocusPlatformSettings { tokenEnc: string; updatedAt: string; updatedBy?: string }

export interface ManagedConfig {
  managed: true;
  companyId: number | string;
  tokenHomologacaoEnc?: string | null;
  tokenProducaoEnc?: string | null;
  certificadoValidoAte?: string | null;
  certificadoCnpj?: string | null;
  habilitaNfe?: boolean;
  habilitaNfce?: boolean;
}

export interface CompanyInput {
  stateRegistration?: string;
  municipalRegistration?: string;
  regimeTributario: 1 | 2 | 3 | 4;
  habilitaNfe: boolean;
  habilitaNfce: boolean;
  cscHomologacao?: string;
  idTokenHomologacao?: string;
  cscProducao?: string;
  idTokenProducao?: string;
  certificateBase64?: string;
  certificatePassword?: string;
  environment: 'SANDBOX' | 'PRODUCTION';
}

const digits = (v?: string | null) => (v ?? '').replace(/\D/g, '');

/** CNPJ com dígitos verificadores válidos e base aleatória — usado só na simulação (não é de ninguém conhecido). */
export function fictitiousCnpj() {
  const n = [9, 9, ...Array.from({ length: 6 }, () => Math.floor(Math.random() * 10)), 0, 0, 0, 1];
  const dv = (len: number) => {
    const w = len === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    const r = w.reduce((a, wi, i) => a + n[i] * wi, 0) % 11;
    return r < 2 ? 0 : 11 - r;
  };
  n.push(dv(12));
  n.push(dv(13));
  return n.join('');
}

/** Monta o corpo da API de Empresas a partir do cadastro da empresa + o que a distribuidora informou. */
export function buildCompanyBody(company: any, input: CompanyInput, creating: boolean) {
  const problems: string[] = [];
  const cnpj = digits(company?.document);
  if (cnpj.length !== 14) problems.push('CNPJ');
  const ie = digits(input.stateRegistration ?? company?.stateRegistration);
  if (!ie) problems.push('Inscrição estadual');
  for (const [k, l] of [['legalName', 'Razão social'], ['street', 'Logradouro'], ['number', 'Número'], ['district', 'Bairro'], ['city', 'Município'], ['state', 'UF'], ['zipCode', 'CEP']] as const) {
    if (!company?.[k]) problems.push(l);
  }
  if (digits(company?.zipCode) && digits(company?.zipCode).length !== 8) problems.push('CEP com 8 dígitos');
  if (problems.length) throw new BusinessError('COMPANY_DATA_MISSING', `Complete em Configurações › Empresa: ${problems.join(', ')}.`, { problems });
  if (creating && !input.certificateBase64) throw new BusinessError('CERTIFICATE_REQUIRED', 'Envie o certificado digital A1 (.pfx) e a senha para cadastrar a empresa.');
  if (input.certificateBase64 && !input.certificatePassword) throw new BusinessError('CERTIFICATE_PASSWORD', 'Informe a senha do certificado.');
  if (input.habilitaNfce) {
    const env = input.environment === 'PRODUCTION' ? ['cscProducao', 'idTokenProducao'] as const : ['cscHomologacao', 'idTokenHomologacao'] as const;
    if (creating && (!input[env[0]] || !input[env[1]])) {
      throw new BusinessError('CSC_REQUIRED', `Para NFC-e informe o CSC e o ID do token de ${input.environment === 'PRODUCTION' ? 'produção' : 'homologação'} (gerados no site da SEFAZ do seu estado).`);
    }
  }
  const body: Record<string, unknown> = {
    nome: company.legalName.slice(0, 60),
    ...(company.tradeName ? { nome_fantasia: company.tradeName.slice(0, 60) } : {}),
    cnpj,
    inscricao_estadual: Number(ie),
    ...(digits(input.municipalRegistration) ? { inscricao_municipal: Number(digits(input.municipalRegistration)) } : {}),
    regime_tributario: input.regimeTributario,
    logradouro: company.street, numero: String(company.number).slice(0, 60), bairro: company.district,
    municipio: company.city, uf: String(company.state).toUpperCase(), cep: Number(digits(company.zipCode)),
    ...(company.email ? { email: company.email } : {}),
    ...(digits(company.phone) ? { telefone: digits(company.phone) } : {}),
    habilita_nfe: input.habilitaNfe,
    habilita_nfce: input.habilitaNfce,
    // Notas de compra automáticas: busca as NF-e emitidas contra o CNPJ (manifestação do destinatário) e
    // ignora documentos que não sejam da empresa.
    habilita_manifestacao: true,
    habilita_filtro_mde_destinatario_empresa: true,
    enviar_email_destinatario: false,
    discrimina_impostos: true,
  };
  // Só no cadastro: notas anteriores a hoje não são buscadas (nem cobradas). A Focus não deixa mudar depois.
  if (creating) body.data_inicio_recebimento_nfe = todayBR();
  if (input.certificateBase64) Object.assign(body, { arquivo_certificado_base64: input.certificateBase64, senha_certificado: input.certificatePassword });
  if (input.cscHomologacao) body.csc_nfce_homologacao = input.cscHomologacao;
  if (input.idTokenHomologacao) body.id_token_nfce_homologacao = Number(digits(input.idTokenHomologacao));
  if (input.cscProducao) body.csc_nfce_producao = input.cscProducao;
  if (input.idTokenProducao) body.id_token_nfce_producao = Number(digits(input.idTokenProducao));
  return body;
}

/** Erros da API de Empresas em português claro (sem ecoar o certificado nem a senha). */
function companyError(status: number, data: any): never {
  if (status === 422 || status === 400) {
    const msgs = (data?.erros ?? []).map((e: any) => String(e.mensagem ?? '').replace(/^Arquivo certificado base64\s*/i, 'Certificado: ')).filter(Boolean);
    throw new BusinessError('FOCUS_COMPANY_INVALID', `A Focus NFe recusou o cadastro: ${msgs.join('; ') || data?.mensagem || 'dados inválidos'}.`);
  }
  if (status === 404) throw new BusinessError('FOCUS_COMPANY_NOT_FOUND', 'A empresa não foi encontrada na conta Focus da plataforma.');
  throw new BusinessError('FOCUS_ERROR', `Erro ${status} na Focus NFe: ${data?.mensagem ?? 'tente novamente'}.`);
}

@Injectable()
export class FocusCompaniesService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  async platformToken() {
    const row = await this.prisma.platformSetting.findUnique({ where: { key: FOCUS_PLATFORM_KEY } });
    const v = row?.value as unknown as FocusPlatformSettings | undefined;
    return v?.tokenEnc ? decryptSecret(v.tokenEnc) : null;
  }

  async platformStatus() {
    const row = await this.prisma.platformSetting.findUnique({ where: { key: FOCUS_PLATFORM_KEY } });
    const v = row?.value as unknown as FocusPlatformSettings | undefined;
    const managed = await this.prisma.tenantIntegration.count({ where: { provider: FOCUS, config: { path: ['managed'], equals: true } } });
    return { configured: !!v?.tokenEnc, updatedAt: v?.updatedAt ?? null, managedCompanies: managed };
  }

  /** Painel da plataforma: guarda o token de revenda depois de validá-lo na API de Empresas. */
  async savePlatformToken(ctx: Pick<RequestContext, 'tenantId' | 'userId' | 'ip'>, token: string) {
    const res = await new FocusClient('PRODUCTION', token).request('GET', '/empresas');
    if (res.status >= 400) throw new BusinessError('FOCUS_UNAUTHORIZED', 'A Focus não aceitou este token para a API de Empresas. Use o token da conta (Painel API › Tokens de acesso).');
    const value: FocusPlatformSettings = { tokenEnc: encryptSecret(token), updatedAt: new Date().toISOString(), updatedBy: ctx.userId };
    await this.prisma.platformSetting.upsert({ where: { key: FOCUS_PLATFORM_KEY }, update: { value: value as any }, create: { key: FOCUS_PLATFORM_KEY, value: value as any } });
    await this.audit.log(ctx, 'platform.focus_token', 'platform_setting', FOCUS_PLATFORM_KEY, {});
    return this.platformStatus();
  }

  async removePlatformToken(ctx: Pick<RequestContext, 'tenantId' | 'userId' | 'ip'>) {
    await this.prisma.platformSetting.deleteMany({ where: { key: FOCUS_PLATFORM_KEY } });
    await this.audit.log(ctx, 'platform.focus_token_removed', 'platform_setting', FOCUS_PLATFORM_KEY, {});
    return this.platformStatus();
  }

  private async client() {
    const token = await this.platformToken();
    if (!token) throw new BusinessError('FOCUS_PLATFORM_NOT_CONFIGURED', 'O cadastro automático na Focus ainda não está disponível. Fale com o suporte ou conecte o token da sua própria conta Focus.');
    return new FocusClient('PRODUCTION', token);
  }

  /**
   * Envia o cadastro em modo SIMULAÇÃO (`dry_run=1`): a Focus valida sem gravar.
   * Por segurança, confere depois se a empresa foi gravada mesmo assim e avisa.
   */
  private async dryRun(client: FocusClient, method: 'POST' | 'PUT', path: string, body: Record<string, unknown>) {
    let res: { status: number; data: any };
    try {
      res = await client.request(method, `${path}?dry_run=1`, body);
    } catch (e) {
      if (e instanceof BusinessError && e.code === 'FOCUS_UNAUTHORIZED') {
        return { ok: false, status: 401, reached: true, messages: ['A Focus recusou o token de revenda da plataforma.'], persisted: null };
      }
      if (e instanceof BusinessError) throw e;
      return { ok: false, status: 0, reached: false, messages: ['Sem resposta da Focus NFe (rede ou serviço indisponível).'], persisted: null };
    }
    const d = res.data ?? {};
    const messages: string[] = (d.erros ?? []).map((x: any) => [x.campo, String(x.mensagem ?? '').replace(/^Arquivo certificado base64\s*/i, 'Certificado: ')].filter(Boolean).join(' — '));
    if (!messages.length && d.mensagem) messages.push(String(d.mensagem));
    let persisted: { id: unknown } | null = null;
    if (method === 'POST' && res.status < 300 && d.id) {
      const got = await client.request('GET', `/empresas/${d.id}`).catch(() => null);
      if (got && got.status < 300) persisted = { id: d.id };
    }
    return {
      ok: res.status < 300, status: res.status, reached: true, messages, persisted,
      summary: res.status < 300 ? { nome: d.nome ?? null, cnpj: d.cnpj ?? null, municipio: d.municipio ?? null, uf: d.uf ?? null, certificadoValidoAte: d.certificado_valido_ate ?? null, certificadoCnpj: d.certificado_cnpj ?? null } : null,
    };
  }

  /** Painel da plataforma: simulação com uma empresa fictícia, para provar token, endereço e formato. */
  async simulatePlatform(ctx: Pick<RequestContext, 'tenantId' | 'userId' | 'ip'>) {
    const client = await this.client();
    const body = {
      nome: 'EMPRESA FICTICIA SIMULACAO DISTRIBUIFLOW LTDA', nome_fantasia: 'Simulação DistribuiFlow', cnpj: fictitiousCnpj(),
      inscricao_estadual: 1234567890, regime_tributario: 1, logradouro: 'Rua de Teste', numero: '1', bairro: 'Centro',
      municipio: 'Belo Horizonte', uf: 'MG', cep: 30110000, habilita_nfe: true, habilita_nfce: true, enviar_email_destinatario: false,
    };
    const r = await this.dryRun(client, 'POST', '/empresas', body);
    await this.audit.log(ctx, 'platform.focus_simulation', 'platform_setting', FOCUS_PLATFORM_KEY, { status: r.status, persisted: !!r.persisted });
    return r;
  }

  /** Distribuidora: valida o cadastro real (dados + certificado) sem gravar na Focus nem aqui. */
  async simulate(ctx: RequestContext, input: CompanyInput) {
    const company = await this.prisma.company.findUnique({ where: { tenantId: ctx.tenantId } });
    const existing = await this.prisma.tenantIntegration.findUnique({ where: { tenantId_provider: { tenantId: ctx.tenantId, provider: FOCUS } } });
    const prev = (existing?.config ?? null) as ManagedConfig | null;
    const companyId = prev?.managed ? prev.companyId : null;
    const body = buildCompanyBody(company, input, false);
    const r = await this.dryRun(await this.client(), companyId ? 'PUT' : 'POST', companyId ? `/empresas/${companyId}` : '/empresas', body);
    await this.audit.log(ctx, 'fiscal.focus_simulation', 'tenant_integration', FOCUS, { status: r.status, certificateSent: !!input.certificateBase64, persisted: !!r.persisted });
    return r;
  }

  /** Cria (ou atualiza) a empresa na Focus e conecta a emissão da distribuidora com o token devolvido. */
  async provision(ctx: RequestContext, input: CompanyInput) {
    const company = await this.prisma.company.findUnique({ where: { tenantId: ctx.tenantId } });
    const existing = await this.prisma.tenantIntegration.findUnique({ where: { tenantId_provider: { tenantId: ctx.tenantId, provider: FOCUS } } });
    const prev = (existing?.config ?? null) as ManagedConfig | null;
    const companyId = prev?.managed ? prev.companyId : null;
    const body = buildCompanyBody(company, input, !companyId);
    const client = await this.client();

    let res: { status: number; data: any };
    try {
      res = companyId ? await client.request('PUT', `/empresas/${companyId}`, body) : await client.request('POST', '/empresas', body);
    } catch (e) {
      if (e instanceof BusinessError) {
        if (e.code === 'FOCUS_UNAUTHORIZED') throw new BusinessError('FOCUS_PLATFORM_UNAUTHORIZED', 'O token de revenda da plataforma foi recusado pela Focus. Avise o suporte do DistribuiFlow.');
        throw e;
      }
      throw new BusinessError('FISCAL_COMMUNICATION', 'Sem resposta da Focus NFe. Tente novamente em instantes.');
    }
    if (res.status >= 300) companyError(res.status, res.data);
    let data = res.data ?? {};
    const id = data.id ?? companyId;
    // Alguns retornos não trazem os tokens: busca a empresa para obtê-los.
    if (id && (!data.token_homologacao || !data.token_producao)) {
      const got = await client.request('GET', `/empresas/${id}`).catch(() => null);
      if (got && got.status < 300) data = { ...got.data, ...Object.fromEntries(Object.entries(data).filter(([, v]) => v !== '' && v != null)) };
    }
    const tokenH = data.token_homologacao || (prev?.tokenHomologacaoEnc ? decryptSecret(prev.tokenHomologacaoEnc) : '');
    const tokenP = data.token_producao || (prev?.tokenProducaoEnc ? decryptSecret(prev.tokenProducaoEnc) : '');
    const config: ManagedConfig = {
      managed: true, companyId: id,
      tokenHomologacaoEnc: tokenH ? encryptSecret(tokenH) : null,
      tokenProducaoEnc: tokenP ? encryptSecret(tokenP) : null,
      certificadoValidoAte: data.certificado_valido_ate ?? prev?.certificadoValidoAte ?? null,
      certificadoCnpj: data.certificado_cnpj ?? prev?.certificadoCnpj ?? null,
      habilitaNfe: input.habilitaNfe, habilitaNfce: input.habilitaNfce,
    };
    const active = input.environment === 'PRODUCTION' ? tokenP : tokenH;
    const record = {
      environment: input.environment, config: config as any, lastCheckAt: new Date(),
      apiKeyEnc: active ? encryptSecret(active) : existing?.apiKeyEnc ?? encryptSecret('pendente'),
      enabled: !!active, lastError: active ? null : 'A Focus não devolveu o token deste ambiente',
    };
    await this.prisma.tenantIntegration.upsert({
      where: { tenantId_provider: { tenantId: ctx.tenantId, provider: FOCUS } },
      update: record,
      create: { ...record, tenantId: ctx.tenantId, provider: FOCUS, webhookId: randomBytes(16).toString('hex'), createdById: ctx.userId },
    });
    if (active) {
      await this.prisma.fiscalSettings.update({ where: { tenantId: ctx.tenantId }, data: { provider: FOCUS, environment: input.environment === 'PRODUCTION' ? 'PRODUCAO' : 'HOMOLOGACAO' } });
    }
    await this.audit.log(ctx, companyId ? 'fiscal.focus_company_update' : 'fiscal.focus_company_create', 'tenant_integration', FOCUS,
      { focusCompanyId: id, environment: input.environment, certificateSent: !!input.certificateBase64, nfe: input.habilitaNfe, nfce: input.habilitaNfce });
    return { companyId: id, connected: !!active, certificadoValidoAte: config.certificadoValidoAte, tokensReceived: { homologacao: !!tokenH, producao: !!tokenP } };
  }

  /** Troca o ambiente de emissão usando os tokens já recebidos da Focus. */
  async switchEnvironment(ctx: RequestContext, environment: 'SANDBOX' | 'PRODUCTION') {
    const i = await this.prisma.tenantIntegration.findUnique({ where: { tenantId_provider: { tenantId: ctx.tenantId, provider: FOCUS } } });
    const cfg = i?.config as ManagedConfig | null;
    if (!i || !cfg?.managed) throw new BusinessError('FOCUS_NOT_MANAGED', 'Disponível apenas para empresas cadastradas automaticamente');
    const enc = environment === 'PRODUCTION' ? cfg.tokenProducaoEnc : cfg.tokenHomologacaoEnc;
    if (!enc) throw new BusinessError('FOCUS_TOKEN_MISSING', 'A Focus ainda não liberou o token deste ambiente.');
    await this.prisma.tenantIntegration.update({ where: { id: i.id }, data: { environment, apiKeyEnc: enc, enabled: true, lastError: null } });
    await this.prisma.fiscalSettings.update({ where: { tenantId: ctx.tenantId }, data: { provider: FOCUS, environment: environment === 'PRODUCTION' ? 'PRODUCAO' : 'HOMOLOGACAO' } });
    await this.audit.log(ctx, 'fiscal.environment', 'tenant_integration', FOCUS, { environment });
    return { ok: true, environment };
  }
}

