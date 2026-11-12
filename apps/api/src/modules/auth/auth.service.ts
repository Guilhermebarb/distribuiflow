import { HttpException, HttpStatus, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { hash, verify } from '@node-rs/argon2';
import { createHash, randomBytes } from 'node:crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../../common/audit.service';
import { BusinessError } from '../../common/errors';
import { ProvisioningService } from '../tenancy/provisioning.service';
import { MailService } from './mail.service';

export const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
const MAX_FAILED = 5;
const LOCK_MINUTES = 15;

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
  }) {
    const email = input.owner.email.toLowerCase().trim();
    const exists = await this.prisma.user.findUnique({ where: { email } });
    if (exists) throw new BusinessError('EMAIL_IN_USE', 'Já existe um usuário com este e-mail. Faça login para acessar.');
    const passwordHash = await hashPassword(input.owner.password);
    return this.prisma.tx(async (tx) => {
      const user = await tx.user.create({ data: { email, name: input.owner.name, passwordHash } });
      const { tenantId } = await this.provisioning.provision(tx, { company: input.company, owner: { userId: user.id } });
      await this.audit.log({ tenantId, userId: user.id }, 'tenant.register', 'tenant', tenantId, { company: input.company.legalName }, tx);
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

    const token = randomBytes(32).toString('base64url');
    const session = await this.prisma.userSession.create({
      data: {
        userId: user.id,
        tokenHash: sha256(token),
        activeTenantId,
        ip: meta.ip,
        userAgent: meta.userAgent?.slice(0, 250),
        expiresAt: new Date(Date.now() + this.ttlMs()),
      },
    });
    await this.audit.log({ tenantId: activeTenantId ?? '', userId: user.id, ip: meta.ip }, 'auth.login', 'session', session.id);
    return { token, sessionId: session.id, expiresAt: session.expiresAt, activeTenantId, userId: user.id };
  }

  async logout(sessionId: string) {
    await this.prisma.userSession.update({ where: { id: sessionId }, data: { revokedAt: new Date() } });
  }

  async me(userId: string, sessionId: string) {
    const session = await this.prisma.userSession.findUniqueOrThrow({ where: { id: sessionId } });
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        id: true, name: true, email: true, isPlatformAdmin: true, mfaEnabled: true,
        memberships: {
          where: { active: true },
          select: { tenantId: true, role: { select: { key: true, name: true, permissions: { select: { permissionKey: true } } } }, tenant: { select: { name: true, status: true } } },
        },
      },
    });
    const active = user.memberships.find((m) => m.tenantId === session.activeTenantId);
    const company = active ? await this.prisma.company.findUnique({ where: { tenantId: active.tenantId } }) : null;
    const subscription = active
      ? await this.prisma.subscription.findUnique({ where: { tenantId: active.tenantId }, include: { plan: { include: { features: true } } } })
      : null;
    return {
      user: { id: user.id, name: user.name, email: user.email, isPlatformAdmin: user.isPlatformAdmin, mfaEnabled: user.mfaEnabled },
      tenants: user.memberships.map((m) => ({ id: m.tenantId, name: m.tenant.name, status: m.tenant.status, role: m.role.name })),
      activeTenant: active
        ? {
            id: active.tenantId,
            name: active.tenant.name,
            status: active.tenant.status,
            company: company && { legalName: company.legalName, tradeName: company.tradeName, document: company.document, timezone: company.timezone },
            role: { key: active.role.key, name: active.role.name },
            permissions: active.role.permissions.map((p) => p.permissionKey),
            plan: subscription && {
              code: subscription.plan.code,
              name: subscription.plan.name,
              status: subscription.status,
              features: subscription.plan.features.filter((f) => f.enabled).map((f) => f.featureKey),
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
