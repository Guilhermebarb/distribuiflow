import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { API_KEY_SCOPES } from '@distribuiflow/shared';
import { ALLOW_SUSPENDED, AUTH_ONLY, FEATURE, IS_PUBLIC, PERMS, PLATFORM_ADMIN, RequestContext } from '../../common/context';
import { Forbidden } from '../../common/errors';
import { PrismaService } from '../../prisma/prisma.service';
import { sha256 } from './auth.service';

export const SESSION_COOKIE = 'df_session';
export const CSRF_COOKIE = 'df_csrf';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function safeEqual(a: string, b: string) {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/**
 * Guard global: autentica a sessão, resolve a empresa ativa (tenant) a partir da SESSÃO
 * — nunca de parâmetro enviado pelo cliente — e verifica permissões no servidor.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;

    const req = context.switchToHttp().getRequest<Request & { ctx?: RequestContext; cookies?: Record<string, string> }>();
    const header = req.headers.authorization;
    const bearer = header?.startsWith('Bearer ') ? header.slice(7) : undefined;
    const cookieToken = req.cookies?.[SESSION_COOKIE];
    const token = bearer ?? cookieToken;
    if (!token) throw new UnauthorizedException({ code: 'UNAUTHENTICATED', message: 'Sessão não encontrada. Faça login.' });
    if (bearer?.startsWith('dfk_')) return this.apiKey(req, bearer, targets);

    // Proteção CSRF (double-submit) para autenticação via cookie.
    if (!bearer && !SAFE_METHODS.has(req.method)) {
      const sent = String(req.headers['x-csrf-token'] ?? '');
      const expected = req.cookies?.[CSRF_COOKIE] ?? '';
      if (!sent || !expected || !safeEqual(sent, expected)) throw new Forbidden('Token CSRF inválido', 'CSRF');
    }

    const session = await this.prisma.userSession.findUnique({
      where: { tokenHash: sha256(token) },
      include: { user: { select: { id: true, name: true, active: true, isPlatformAdmin: true, mfaEnabled: true } } },
    });
    if (!session || session.revokedAt || session.expiresAt < new Date() || !session.user.active) {
      throw new UnauthorizedException({ code: 'SESSION_EXPIRED', message: 'Sessão expirada. Faça login novamente.' });
    }
    if (Date.now() - session.lastSeenAt.getTime() > 5 * 60_000) {
      await this.prisma.userSession.update({ where: { id: session.id }, data: { lastSeenAt: new Date() } });
    }

    const ctx: RequestContext = {
      userId: session.userId,
      userName: session.user.name,
      sessionId: session.id,
      tenantId: '',
      permissions: new Set(),
      isPlatformAdmin: session.user.isPlatformAdmin,
      ip: req.ip,
    };
    req.ctx = ctx;

    if (this.reflector.getAllAndOverride<boolean>(PLATFORM_ADMIN, targets)) {
      if (!session.user.isPlatformAdmin) throw new Forbidden('Acesso exclusivo da administração da plataforma');
      if (!session.user.mfaEnabled) throw new Forbidden('O painel da plataforma exige verificação em duas etapas. Ative-a em Configurações › Segurança.', 'MFA_REQUIRED');
      return true;
    }
    if (this.reflector.getAllAndOverride<boolean>(AUTH_ONLY, targets)) return true;

    if (!session.activeTenantId) throw new Forbidden('Nenhuma empresa ativa nesta sessão', 'NO_TENANT');
    const membership = await this.prisma.membership.findUnique({
      where: { tenantId_userId: { tenantId: session.activeTenantId, userId: session.userId } },
      include: { tenant: { select: { status: true, settings: { select: { requireMfaForAdmins: true } }, subscription: { select: { planId: true, plan: { select: { features: { where: { enabled: true }, select: { featureKey: true } } } } } } } }, role: { select: { key: true, permissions: { select: { permissionKey: true } } } } },
    });
    if (!membership || !membership.active) throw new Forbidden('Sem acesso a esta empresa', 'TENANT_FORBIDDEN');
    if (membership.tenant.status === 'CANCELLED') throw new Forbidden('Empresa cancelada', 'TENANT_CANCELLED');
    if (membership.tenant.status === 'SUSPENDED' && !SAFE_METHODS.has(req.method) && !this.reflector.getAllAndOverride<boolean>(ALLOW_SUSPENDED, targets)) {
      throw new Forbidden('Empresa suspensa: acesso somente para consulta e exportação de dados', 'TENANT_SUSPENDED');
    }
    // Sem plano: só consulta até a empresa escolher um plano (rotas de regularização continuam liberadas).
    if (membership.tenant.subscription && !membership.tenant.subscription.planId && !SAFE_METHODS.has(req.method) && !this.reflector.getAllAndOverride<boolean>(ALLOW_SUSPENDED, targets)) {
      throw new Forbidden('Nenhum plano ativo: escolha um plano em Configurações › Assinatura para voltar a lançar dados.', 'NO_PLAN');
    }
    if (membership.tenant.settings?.requireMfaForAdmins && ['owner', 'admin'].includes(membership.role.key) && !session.user.mfaEnabled) {
      throw new Forbidden('Esta empresa exige verificação em duas etapas para administradores. Ative-a para continuar.', 'MFA_REQUIRED');
    }
    ctx.tenantId = session.activeTenantId;
    ctx.roleKey = membership.role.key;
    ctx.permissions = new Set(membership.role.permissions.map((p) => p.permissionKey));

    const required = this.reflector.getAllAndOverride<string[]>(PERMS, targets) ?? [];
    const missing = required.filter((p) => !ctx.permissions.has(p));
    if (missing.length) throw new Forbidden(`Permissão necessária: ${missing.join(', ')}`);
    this.checkFeature(targets, membership.tenant.subscription?.plan?.features.map((f) => f.featureKey) ?? []);
    return true;
  }

  private checkFeature(targets: Parameters<Reflector['getAllAndOverride']>[1], features: string[]) {
    const feature = this.reflector.getAllAndOverride<string>(FEATURE, targets);
    if (feature && !features.includes(feature)) {
      const which: Record<string, string> = {
        deliveries: 'Entregas e rotas fazem parte dos planos Pro e Business.',
        field_sales: 'Vendedor externo faz parte do plano Business.',
        integrations: 'Integrações fazem parte dos planos Pro e Business.',
        automations: 'Automações fazem parte do plano Business.',
      };
      throw new Forbidden(`${which[feature] ?? 'Recurso não incluído no plano contratado.'} Veja os planos em Configurações › Assinatura.`, 'PLAN_FEATURE');
    }
  }

  /**
   * Chave de API (integração de sistemas). Regras:
   *  - só rotas que exigem permissão explícita (nada de rotas de login, conta ou painel da plataforma);
   *  - permissões = as escolhidas na chave ∩ as permitidas para API ∩ as que a pessoa que criou ainda tem;
   *  - a empresa precisa de um plano com integrações; empresa suspensa só consulta.
   */
  private async apiKey(req: Request & { ctx?: RequestContext }, token: string, targets: Parameters<Reflector['getAllAndOverride']>[1]) {
    const key = await this.prisma.apiKey.findUnique({ where: { tokenHash: sha256(token) } });
    if (!key || key.revokedAt) throw new UnauthorizedException({ code: 'API_KEY_INVALID', message: 'Chave de API inválida ou revogada.' });
    const required = this.reflector.getAllAndOverride<string[]>(PERMS, targets) ?? [];
    if (this.reflector.getAllAndOverride<boolean>(PLATFORM_ADMIN, targets) || this.reflector.getAllAndOverride<boolean>(AUTH_ONLY, targets) || !required.length) {
      throw new Forbidden('Esta rota não está disponível para chaves de API.', 'API_KEY_ROUTE');
    }
    const membership = await this.prisma.membership.findUnique({
      where: { tenantId_userId: { tenantId: key.tenantId, userId: key.createdById } },
      include: { user: { select: { name: true, active: true } }, tenant: { select: { status: true, apiAccess: true, subscription: { select: { planId: true, plan: { select: { features: { where: { enabled: true }, select: { featureKey: true } } } } } } } }, role: { select: { permissions: { select: { permissionKey: true } } } } },
    });
    if (!membership?.active || !membership.user.active) {
      throw new UnauthorizedException({ code: 'API_KEY_OWNER_INACTIVE', message: 'A pessoa que criou esta chave não tem mais acesso à empresa. Crie uma nova chave.' });
    }
    if (membership.tenant.status === 'CANCELLED') throw new Forbidden('Empresa cancelada', 'TENANT_CANCELLED');
    if (membership.tenant.apiAccess !== 'ENABLED') throw new Forbidden('A integração desta empresa não está liberada. Fale com o suporte do DistribuiFlow.', 'API_ACCESS_DISABLED');
    if (membership.tenant.status === 'SUSPENDED' && !SAFE_METHODS.has(req.method)) throw new Forbidden('Empresa suspensa: acesso somente para consulta', 'TENANT_SUSPENDED');
    if (membership.tenant.subscription && !membership.tenant.subscription.planId && !SAFE_METHODS.has(req.method)) throw new Forbidden('Nenhum plano ativo.', 'NO_PLAN');
    const features = membership.tenant.subscription?.plan?.features.map((f) => f.featureKey) ?? [];
    if (!features.includes('integrations')) throw new Forbidden('A API aberta faz parte dos planos Pro e Business. Veja os planos em Configurações › Assinatura.', 'PLAN_FEATURE');
    const rolePerms = new Set(membership.role.permissions.map((p) => p.permissionKey));
    const permissions = new Set(key.scopes.filter((s) => rolePerms.has(s) && (API_KEY_SCOPES as string[]).includes(s)));
    const missing = required.filter((p) => !permissions.has(p));
    if (missing.length) throw new Forbidden(`A chave de API não tem a permissão: ${missing.join(', ')}`);
    this.checkFeature(targets, features);

    req.ctx = {
      userId: key.createdById, userName: `API: ${key.name}`, sessionId: '', tenantId: key.tenantId, permissions,
      roleKey: 'api', isPlatformAdmin: false, ip: req.ip, apiKeyId: key.id,
    };
    if (!key.lastUsedAt || Date.now() - key.lastUsedAt.getTime() > 5 * 60_000) {
      await this.prisma.apiKey.update({ where: { id: key.id }, data: { lastUsedAt: new Date(), lastUsedIp: req.ip ?? null } });
    }
    return true;
  }
}
