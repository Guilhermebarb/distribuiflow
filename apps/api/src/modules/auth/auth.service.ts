import { BusinessModules, modulesOf } from '@distribuiflow/shared';
import { HttpException, HttpStatus, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { hash, verify } from '@node-rs/argon2';
import { createHash, randomBytes } from 'node:crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../../common/audit.service';
import { BusinessError } from '../../common/errors';
import { ProvisioningService } from '../tenancy/provisioning.service';
import QRCode from 'qrcode';
import { MailService } from './mail.service';
import { base32Decode, base32Encode, decryptSecret, encryptSecret, generateRecoveryCodes, generateSecret, hashRecovery, normalizeRecovery, otpauthUri, verifyTotp } from './totp';

export const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
/** Versão vigente dos Termos de Uso / Política de Privacidade. Deve ser igual a LEGAL.version em apps/web/src/lib/legal.ts (há teste). */
export const LEGAL_TERMS_VERSION = '2026-11-14';
const MAX_FAILED = 5;
const LOCK_MINUTES = 15;
const MFA_CHALLENGE_MINUTES = 5;
const MFA_MAX_ATTEMPTS = 5;

export async function hashPassword(pw: string) {
  return hash(pw, { memoryCost: 19456, timeCost: 2, parallelism: 1 });
}

@Injectable()
export class AuthService {
  private readonly log = new Logger('Auth');
  constructor(
    private readonly prisma: PrismaService,
    private readonly provisioning: ProvisioningService,
    private readonly audit: AuditService,
    private readonly mail: MailService,
  ) {}

  private ttlMs() {
    return Number(process.env.SESSION_TTL_HOURS ?? 12) * 3600_000;
  }

  async register(input: {
    company: { legalName: string; tradeName?: string; document?: string; segment?: string; email?: string; phone?: string };
    owner: { name: string; email: string; password: string };
    termsVersion: string;
    modules?: BusinessModules;
  }, meta: { ip?: string } = {}) {
    if (input.termsVersion !== LEGAL_TERMS_VERSION) {
      throw new BusinessError('TERMS_OUTDATED', 'Os termos de uso foram atualizados. Recarregue a página e aceite a versão vigente.');
    }
    const email = input.owner.email.toLowerCase().trim();
    const exists = await this.prisma.user.findUnique({ where: { email } });
    if (exists) throw new BusinessError('EMAIL_IN_USE', 'Já existe um usuário com este e-mail. Faça login para acessar.');
    const passwordHash = await hashPassword(input.owner.password);
    return this.prisma.tx(async (tx) => {
      const user = await tx.user.create({
        data: { email, name: input.owner.name, passwordHash, termsVersion: input.termsVersion, termsAcceptedAt: new Date(), termsAcceptedIp: meta.ip?.slice(0, 64) },
      });
      const { tenantId } = await this.provisioning.provision(tx, { company: input.company, owner: { userId: user.id }, modules: input.modules });
      await this.audit.log({ tenantId, userId: user.id, ip: meta.ip }, 'tenant.register', 'tenant', tenantId, { company: input.company.legalName }, tx);
      await this.audit.log({ tenantId, userId: user.id, ip: meta.ip }, 'user.terms_accepted', 'user', user.id, { version: input.termsVersion }, tx);
      return { userId: user.id, tenantId };
    });
  }

  async login(email: string, password: string, meta: { ip?: string; userAgent?: string; tenantId?: string }) {
    const user = await this.prisma.user.findUnique({
      where: { email: email.toLowerCase().trim() },
      include: { memberships: { where: { active: true }, include: { tenant: true } } },
    });
    const invalid = new UnauthorizedException({ code: 'INVALID_CREDENTIALS', message: 'E-mail ou senha inválidos' });
    if (!user || !user.active) {
      await verify('$argon2id$v=19$m=19456,t=2,p=1$c29tZXNhbHRzb21lc2FsdA$Zm9vYmFyZm9vYmFyZm9vYmFyZm9vYmFyZm9vYmFy', password).catch(() => false);
      throw invalid;
    }
    if (user.lockedUntil && user.lockedUntil > new Date()) {
      throw new HttpException(
        { code: 'ACCOUNT_LOCKED', message: 'Muitas tentativas inválidas. Tente novamente mais tarde ou redefina sua senha.' },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const ok = await verify(user.passwordHash, password).catch(() => false);
    if (!ok) {
      const failed = user.failedLoginCount + 1;
      await this.prisma.user.update({
        where: { id: user.id },
        data: { failedLoginCount: failed, lockedUntil: failed >= MAX_FAILED ? new Date(Date.now() + LOCK_MINUTES * 60_000) : null },
      });
      await this.audit.log({ tenantId: '', userId: user.id, ip: meta.ip }, 'auth.login_failed', 'user', user.id);
      throw invalid;
    }
    await this.prisma.user.update({ where: { id: user.id }, data: { failedLoginCount: 0, lockedUntil: null } });

    const usable = user.memberships.filter((m) => m.tenant.status !== 'CANCELLED');
    let activeTenantId: string | null = null;
    if (meta.tenantId) {
      if (!usable.some((m) => m.tenantId === meta.tenantId)) throw invalid;
      activeTenantId = meta.tenantId;
    } else if (usable.length >= 1) {
      activeTenantId = usable[0].tenantId;
    }
    if (!activeTenantId && !user.isPlatformAdmin) {
      throw new UnauthorizedException({ code: 'NO_TENANT', message: 'Usuário sem empresa ativa vinculada' });
    }

    // Segunda etapa: senha correta, mas a sessão só nasce após o código do autenticador.
    if (user.mfaEnabled) {
      const mfaToken = randomBytes(32).toString('base64url');
      const ch = await this.prisma.mfaChallenge.create({
        data: { userId: user.id, tokenHash: sha256(mfaToken), tenantId: activeTenantId, ip: meta.ip, userAgent: meta.userAgent?.slice(0, 250), expiresAt: new Date(Date.now() + MFA_CHALLENGE_MINUTES * 60_000) },
      });
      await this.audit.log({ tenantId: activeTenantId ?? '', userId: user.id, ip: meta.ip }, 'auth.mfa_challenge', 'user', user.id, { challengeId: ch.id });
      return { mfaRequired: true as const, mfaToken, expiresAt: ch.expiresAt };
    }
    return this.createSession(user.id, activeTenantId, meta, 'auth.login');
  }

  private async createSession(userId: string, activeTenantId: string | null, meta: { ip?: string; userAgent?: string }, action: string) {
    const token = randomBytes(32).toString('base64url');
    const session = await this.prisma.userSession.create({
      data: {
        userId,
        tokenHash: sha256(token),
        activeTenantId,
        ip: meta.ip,
        userAgent: meta.userAgent?.slice(0, 250),
        expiresAt: new Date(Date.now() + this.ttlMs()),
      },
    });
    await this.audit.log({ tenantId: activeTenantId ?? '', userId, ip: meta.ip }, action, 'session', session.id);
    return { mfaRequired: false as const, token, sessionId: session.id, expiresAt: session.expiresAt, activeTenantId, userId };
  }

  /** Confere o código do autenticador (ou um código de recuperação) e cria a sessão. */
  async verifyMfa(mfaToken: string, code: string, meta: { ip?: string; userAgent?: string }) {
    const invalid = (msg = 'Código inválido') => new UnauthorizedException({ code: 'MFA_INVALID', message: msg });
    const ch = await this.prisma.mfaChallenge.findUnique({ where: { tokenHash: sha256(mfaToken) } });
    if (!ch || ch.usedAt || ch.expiresAt < new Date()) {
      throw new UnauthorizedException({ code: 'MFA_EXPIRED', message: 'Verificação expirada. Entre novamente com e-mail e senha.' });
    }
    // Conta a tentativa de forma atômica antes de verificar (limite por desafio).
    const bumped = await this.prisma.mfaChallenge.updateMany({ where: { id: ch.id, usedAt: null, attempts: { lt: MFA_MAX_ATTEMPTS } }, data: { attempts: { increment: 1 } } });
    if (!bumped.count) {
      await this.prisma.mfaChallenge.update({ where: { id: ch.id }, data: { usedAt: new Date() } });
      throw new HttpException({ code: 'MFA_TOO_MANY', message: 'Muitas tentativas. Entre novamente com e-mail e senha.' }, HttpStatus.TOO_MANY_REQUESTS);
    }
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: ch.userId } });
    if (!user.active || !user.mfaEnabled || !user.mfaSecret) throw invalid();

    const secret = base32Decode(decryptSecret(user.mfaSecret));
    const step = verifyTotp(secret, code, { lastUsedStep: user.mfaLastUsedStep });
    let method = 'totp';
    if (step !== null) {
      // Condicional: impede que duas requisições simultâneas usem o mesmo código.
      const r = await this.prisma.user.updateMany({ where: { id: user.id, OR: [{ mfaLastUsedStep: null }, { mfaLastUsedStep: { lt: step } }] }, data: { mfaLastUsedStep: step } });
      if (!r.count) throw invalid('Código já utilizado. Aguarde o próximo código do aplicativo.');
    } else {
      const h = hashRecovery(code);
      if (!normalizeRecovery(code) || !user.mfaRecoveryCodes.includes(h)) {
        await this.audit.log({ tenantId: ch.tenantId ?? '', userId: user.id, ip: meta.ip }, 'auth.mfa_failed', 'user', user.id);
        throw invalid();
      }
      await this.prisma.user.update({ where: { id: user.id }, data: { mfaRecoveryCodes: user.mfaRecoveryCodes.filter((x) => x !== h) } });
      method = 'recovery_code';
    }
    const used = await this.prisma.mfaChallenge.updateMany({ where: { id: ch.id, usedAt: null }, data: { usedAt: new Date() } });
    if (!used.count) throw invalid();
    const s = await this.createSession(user.id, ch.tenantId, meta, method === 'totp' ? 'auth.login_mfa' : 'auth.login_mfa_recovery');
    return { ...s, remainingRecoveryCodes: method === 'recovery_code' ? user.mfaRecoveryCodes.length - 1 : undefined };
  }

  // ── Gestão do 2FA pelo próprio usuário ──

  /** Eventos de segurança da conta aparecem na auditoria de todas as empresas do usuário. */
  private async auditUser(userId: string, action: string, ip?: string) {
    const ms = await this.prisma.membership.findMany({ where: { userId, active: true }, select: { tenantId: true } });
    if (!ms.length) return this.audit.log({ tenantId: '', userId, ip }, action, 'user', userId);
    for (const m of ms) await this.audit.log({ tenantId: m.tenantId, userId, ip }, action, 'user', userId);
  }

  async mfaStatus(userId: string) {
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    return { enabled: u.mfaEnabled, enabledAt: u.mfaEnabledAt, recoveryCodesLeft: u.mfaRecoveryCodes.length, setupPending: !!u.mfaPendingSecret && !u.mfaEnabled, requiredByPolicy: await this.mfaRequiredByPolicy(userId) };
  }

  /** O usuário é obrigado a ter 2FA? (admin da plataforma, ou admin/proprietário de empresa que exige). */
  async mfaRequiredByPolicy(userId: string) {
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { isPlatformAdmin: true } });
    if (u.isPlatformAdmin) return true;
    const m = await this.prisma.membership.findFirst({
      where: { userId, active: true, role: { key: { in: ['owner', 'admin'] } }, tenant: { settings: { requireMfaForAdmins: true } } },
    });
    return !!m;
  }

  async mfaSetup(userId: string) {
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (u.mfaEnabled) throw new BusinessError('MFA_ALREADY_ENABLED', 'A verificação em duas etapas já está ativa');
    const secret = base32Encode(generateSecret());
    await this.prisma.user.update({ where: { id: userId }, data: { mfaPendingSecret: encryptSecret(secret) } });
    const uri = otpauthUri(secret, u.email);
    const qr = await QRCode.toDataURL(uri, { margin: 1, width: 240, errorCorrectionLevel: 'M' });
    return { otpauthUri: uri, qrCode: qr, secret: secret.replace(/(.{4})/g, '$1 ').trim() };
  }

  async mfaEnable(userId: string, code: string, meta: { ip?: string }) {
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (u.mfaEnabled) throw new BusinessError('MFA_ALREADY_ENABLED', 'A verificação em duas etapas já está ativa');
    if (!u.mfaPendingSecret) throw new BusinessError('MFA_NO_SETUP', 'Inicie a configuração para gerar o QR Code');
    const plain = decryptSecret(u.mfaPendingSecret);
    const step = verifyTotp(base32Decode(plain), code);
    if (step === null) throw new BusinessError('MFA_INVALID', 'Código incorreto. Confira o horário do celular e tente o código atual.');
    const codes = generateRecoveryCodes();
    await this.prisma.user.update({
      where: { id: userId },
      data: { mfaEnabled: true, mfaSecret: u.mfaPendingSecret, mfaPendingSecret: null, mfaLastUsedStep: step, mfaEnabledAt: new Date(), mfaRecoveryCodes: codes.map(hashRecovery) },
    });
    await this.auditUser(userId, 'auth.mfa_enabled', meta.ip);
    return { enabled: true, recoveryCodes: codes };
  }

  private async checkPasswordOrCode(u: { id: string; passwordHash: string; mfaSecret: string | null; mfaLastUsedStep: number | null; mfaRecoveryCodes: string[] }, password: string, code: string) {
    if (!(await verify(u.passwordHash, password).catch(() => false))) throw new BusinessError('INVALID_PASSWORD', 'Senha atual incorreta');
    const step = u.mfaSecret ? verifyTotp(base32Decode(decryptSecret(u.mfaSecret)), code, { lastUsedStep: u.mfaLastUsedStep }) : null;
    if (step !== null) {
      await this.prisma.user.update({ where: { id: u.id }, data: { mfaLastUsedStep: step } });
      return;
    }
    if (!u.mfaRecoveryCodes.includes(hashRecovery(code))) throw new BusinessError('MFA_INVALID', 'Código incorreto');
  }

  async mfaDisable(userId: string, password: string, code: string, meta: { ip?: string }) {
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (!u.mfaEnabled) throw new BusinessError('MFA_NOT_ENABLED', 'A verificação em duas etapas não está ativa');
    if (await this.mfaRequiredByPolicy(userId)) {
      throw new BusinessError('MFA_POLICY', 'Seu perfil exige verificação em duas etapas. Para trocar de celular, gere novos códigos ou peça a redefinição a um administrador.');
    }
    await this.checkPasswordOrCode(u, password, code);
    await this.prisma.user.update({ where: { id: userId }, data: { mfaEnabled: false, mfaSecret: null, mfaPendingSecret: null, mfaRecoveryCodes: [], mfaLastUsedStep: null, mfaEnabledAt: null } });
    await this.auditUser(userId, 'auth.mfa_disabled', meta.ip);
    return { enabled: false };
  }

  async mfaRegenerateCodes(userId: string, password: string, code: string, meta: { ip?: string }) {
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (!u.mfaEnabled) throw new BusinessError('MFA_NOT_ENABLED', 'A verificação em duas etapas não está ativa');
    await this.checkPasswordOrCode(u, password, code);
    const codes = generateRecoveryCodes();
    await this.prisma.user.update({ where: { id: userId }, data: { mfaRecoveryCodes: codes.map(hashRecovery) } });
    await this.auditUser(userId, 'auth.mfa_recovery_regenerated', meta.ip);
    return { recoveryCodes: codes };
  }

  async logout(sessionId: string) {
    await this.prisma.userSession.update({ where: { id: sessionId }, data: { revokedAt: new Date() } });
  }

  /** Aceite (ou novo aceite após atualização) dos termos por um usuário já cadastrado. */
  async acceptTerms(userId: string, version: string, meta: { ip?: string; tenantId?: string | null }) {
    if (version !== LEGAL_TERMS_VERSION) throw new BusinessError('TERMS_OUTDATED', 'Versão dos termos desatualizada. Recarregue a página.');
    await this.prisma.user.update({ where: { id: userId }, data: { termsVersion: version, termsAcceptedAt: new Date(), termsAcceptedIp: meta.ip?.slice(0, 64) } });
    await this.audit.log({ tenantId: meta.tenantId ?? '', userId, ip: meta.ip }, 'user.terms_accepted', 'user', userId, { version });
    return { ok: true, termsVersion: version };
  }

  async me(userId: string, sessionId: string) {
    const session = await this.prisma.userSession.findUniqueOrThrow({ where: { id: sessionId } });
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        id: true, name: true, email: true, isPlatformAdmin: true, mfaEnabled: true, termsVersion: true, termsAcceptedAt: true,
        memberships: {
          where: { active: true },
          select: { tenantId: true, role: { select: { key: true, name: true, permissions: { select: { permissionKey: true } } } }, tenant: { select: { name: true, status: true } } },
        },
      },
    });
    const active = user.memberships.find((m) => m.tenantId === session.activeTenantId);
    const company = active ? await this.prisma.company.findUnique({ where: { tenantId: active.tenantId } }) : null;
    const settings = active ? await this.prisma.companySettings.findUnique({ where: { tenantId: active.tenantId }, select: { modules: true } }) : null;
    const subscription = active
      ? await this.prisma.subscription.findUnique({ where: { tenantId: active.tenantId }, include: { plan: { include: { features: true } } } })
      : null;
    return {
      user: {
        id: user.id, name: user.name, email: user.email, isPlatformAdmin: user.isPlatformAdmin, mfaEnabled: user.mfaEnabled,
        termsVersion: user.termsVersion, termsAcceptedAt: user.termsAcceptedAt, termsCurrentVersion: LEGAL_TERMS_VERSION,
      },
      tenants: user.memberships.map((m) => ({ id: m.tenantId, name: m.tenant.name, status: m.tenant.status, role: m.role.name })),
      activeTenant: active
        ? {
            id: active.tenantId,
            name: active.tenant.name,
            status: active.tenant.status,
            company: company && { legalName: company.legalName, tradeName: company.tradeName, document: company.document, timezone: company.timezone },
            role: { key: active.role.key, name: active.role.name },
            permissions: active.role.permissions.map((p) => p.permissionKey),
            modules: modulesOf(settings?.modules),
            plan: subscription?.plan ? {
              code: subscription.plan.code,
              name: subscription.plan.name,
              status: subscription.status,
              features: subscription.plan.features.filter((f) => f.enabled).map((f) => f.featureKey),
            } : null,
            billing: subscription && {
              status: subscription.status,
              trialEndsAt: subscription.status === 'TRIALING' ? subscription.currentPeriodEnd : null,
              pastDueSince: subscription.pastDueSince,
              suspendAt: subscription.pastDueSince && !subscription.suspendedForBilling ? new Date(subscription.pastDueSince.getTime() + 10 * 86400_000) : null,
              suspendedForBilling: subscription.suspendedForBilling,
              exempt: subscription.billingExempt,
              noPlan: !subscription.planId,
            },
          }
        : null,
    };
  }

  async switchTenant(userId: string, sessionId: string, tenantId: string) {
    const m = await this.prisma.membership.findUnique({ where: { tenantId_userId: { tenantId, userId } }, include: { tenant: true } });
    if (!m || !m.active || m.tenant.status === 'CANCELLED') throw new BusinessError('TENANT_FORBIDDEN', 'Sem acesso a esta empresa');
    await this.prisma.userSession.update({ where: { id: sessionId }, data: { activeTenantId: tenantId } });
  }

  listSessions(userId: string) {
    return this.prisma.userSession.findMany({
      where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
      select: { id: true, ip: true, userAgent: true, createdAt: true, lastSeenAt: true, expiresAt: true },
      orderBy: { lastSeenAt: 'desc' },
    });
  }

  async revokeSession(userId: string, id: string) {
    const r = await this.prisma.userSession.updateMany({ where: { id, userId, revokedAt: null }, data: { revokedAt: new Date() } });
    if (!r.count) throw new BusinessError('SESSION_NOT_FOUND', 'Sessão não encontrada');
  }

  async revokeOthers(userId: string, keepId: string) {
    await this.prisma.userSession.updateMany({ where: { userId, id: { not: keepId }, revokedAt: null }, data: { revokedAt: new Date() } });
  }

  /** Sempre responde igual, exista ou não o e-mail (evita enumeração de usuários). */
  async forgotPassword(email: string) {
    const user = await this.prisma.user.findUnique({ where: { email: email.toLowerCase().trim() } });
    if (!user || !user.active) return;
    const token = randomBytes(32).toString('base64url');
    await this.prisma.passwordResetToken.create({
      data: { userId: user.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 30 * 60_000) },
    });
    const url = `${process.env.APP_PUBLIC_URL ?? 'http://localhost:3000'}/redefinir-senha?token=${token}`;
    await this.mail.send(user.email, 'DistribuiFlow — redefinição de senha', `Para redefinir sua senha acesse: ${url}\nO link expira em 30 minutos.`, { resetToken: token });
  }

  async resetPassword(token: string, password: string) {
    const rec = await this.prisma.passwordResetToken.findUnique({ where: { tokenHash: sha256(token) } });
    if (!rec || rec.usedAt || rec.expiresAt < new Date()) throw new BusinessError('INVALID_TOKEN', 'Link inválido ou expirado');
    const passwordHash = await hashPassword(password);
    await this.prisma.$transaction([
      this.prisma.passwordResetToken.update({ where: { id: rec.id }, data: { usedAt: new Date() } }),
      this.prisma.user.update({ where: { id: rec.userId }, data: { passwordHash, failedLoginCount: 0, lockedUntil: null } }),
      this.prisma.userSession.updateMany({ where: { userId: rec.userId, revokedAt: null }, data: { revokedAt: new Date() } }),
    ]);
    await this.audit.log({ tenantId: '', userId: rec.userId }, 'auth.password_reset', 'user', rec.userId);
  }

  async changePassword(userId: string, sessionId: string, current: string, next: string) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (!(await verify(user.passwordHash, current).catch(() => false))) throw new BusinessError('INVALID_PASSWORD', 'Senha atual incorreta');
    await this.prisma.user.update({ where: { id: userId }, data: { passwordHash: await hashPassword(next) } });
    await this.revokeOthers(userId, sessionId);
  }
}
