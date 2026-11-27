import { Body, Controller, Get, Param, Patch, Post, Put } from '@nestjs/common';
import { weakPasswordReason } from '../../common/passwords';
import { ApiTags } from '@nestjs/swagger';
import { ALL_PERMISSIONS, PERMISSIONS } from '@distribuiflow/shared';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service';
import { Ctx, Perms, RequestContext } from '../../common/context';
import { BusinessError, Forbidden, NotFound } from '../../common/errors';
import { ZBody } from '../../common/zod';
import { PrismaService } from '../../prisma/prisma.service';
import { hashPassword } from '../auth/auth.service';
import { PlanService } from './plan.service';
import { Prisma } from '@prisma/client';
import { randomBytes } from 'node:crypto';

/** Permissões que nunca são delegadas por esta tela (exclusivas do proprietário). */
const OWNER_ONLY = new Set(['subscription.manage']);
const PERSONAL_PREFIX = 'user-';

/**
 * Valida e cria/atualiza o perfil personalizado de um usuário. Regras:
 *  - recurso do plano 'advanced_permissions' (verificado antes da transação);
 *  - ninguém concede permissão que não possui;
 *  - permissões exclusivas do proprietário não são delegáveis.
 */
async function applyPersonalRole(
  tx: Prisma.TransactionClient, ctx: RequestContext, userName: string, permissions: string[], currentRole?: { id: string; key: string } | null,
) {
  const unique = [...new Set(permissions)];
  const denied = unique.filter((p) => OWNER_ONLY.has(p) || !ctx.permissions.has(p));
  if (denied.length) throw new Forbidden(`Você não pode conceder estas permissões: ${denied.join(', ')}`);
  if (!unique.length) throw new BusinessError('NO_PERMISSIONS', 'Selecione ao menos uma permissão');
  if (currentRole?.key.startsWith(PERSONAL_PREFIX)) {
    await tx.rolePermission.deleteMany({ where: { roleId: currentRole.id } });
    await tx.rolePermission.createMany({ data: unique.map((permissionKey) => ({ roleId: currentRole.id, permissionKey })) });
    await tx.role.update({ where: { id: currentRole.id }, data: { name: `Personalizado: ${userName}`.slice(0, 60) } });
    return currentRole.id;
  }
  const role = await tx.role.create({
    data: {
      tenantId: ctx.tenantId, key: `${PERSONAL_PREFIX}${randomBytes(5).toString('hex')}`, name: `Personalizado: ${userName}`.slice(0, 60), isSystem: false,
      permissions: { create: unique.map((permissionKey) => ({ permissionKey })) },
    },
  });
  return role.id;
}

const createUser = z.object({
  name: z.string().min(2).max(120),
  email: z.string().email(),
  temporaryPassword: z.string().min(8).max(128).regex(/[A-Za-z]/).regex(/\d/)
    .superRefine((v, c) => { const why = weakPasswordReason(v); if (why) c.addIssue({ code: z.ZodIssueCode.custom, message: why }); }),
  roleKey: z.string().min(1),
  /** Permissões individuais (opcional). Quando informadas, o usuário recebe um perfil personalizado. */
  permissions: z.array(z.enum(ALL_PERMISSIONS as [string, ...string[]])).optional(),
});
const updateMember = z.object({ roleKey: z.string().optional(), active: z.boolean().optional() });
const rolePerms = z.object({ permissions: z.array(z.enum(ALL_PERMISSIONS as [string, ...string[]])) });
const createRole = z.object({ key: z.string().regex(/^[a-z0-9_-]{2,30}$/), name: z.string().min(2).max(60), permissions: rolePerms.shape.permissions });

@ApiTags('Usuários e permissões')
@Controller('users')
export class UsersController {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly plans: PlanService) {}

  @Get()
  @Perms('users.manage')
  list(@Ctx() ctx: RequestContext) {
    return this.prisma.membership.findMany({
      where: { tenantId: ctx.tenantId },
      select: { id: true, active: true, createdAt: true, user: { select: { id: true, name: true, email: true, mfaEnabled: true } }, role: { select: { key: true, name: true, permissions: { select: { permissionKey: true } } } } },
      orderBy: { createdAt: 'asc' },
    });
  }

  @Post()
  @Perms('users.manage')
  @ZBody(createUser)
  async create(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof createUser>) {
    await this.plans.assertUserLimit(ctx.tenantId);
    if (body.roleKey === 'owner' || body.roleKey.startsWith(PERSONAL_PREFIX)) throw new Forbidden('Este perfil não pode ser atribuído por aqui');
    const role = await this.prisma.role.findUnique({ where: { tenantId_key: { tenantId: ctx.tenantId, key: body.roleKey } } });
    if (!role) throw new NotFound('Perfil');
    if (body.permissions) await this.plans.assertFeature(ctx.tenantId, 'advanced_permissions');
    const email = body.email.toLowerCase().trim();
    return this.prisma.tx(async (tx) => {
      let user = await tx.user.findUnique({ where: { email } });
      if (!user) user = await tx.user.create({ data: { email, name: body.name, passwordHash: await hashPassword(body.temporaryPassword) } });
      const existing = await tx.membership.findUnique({ where: { tenantId_userId: { tenantId: ctx.tenantId, userId: user.id } } });
      if (existing) throw new BusinessError('ALREADY_MEMBER', 'Usuário já pertence a esta empresa');
      const roleId = body.permissions ? await applyPersonalRole(tx, ctx, body.name, body.permissions) : role.id;
      const m = await tx.membership.create({ data: { tenantId: ctx.tenantId, userId: user.id, roleId } });
      await this.audit.log(ctx, 'user.create', 'membership', m.id, { email, baseRole: role.key, permissions: body.permissions ?? 'perfil padrão' }, tx);
      return { id: m.id, userId: user.id };
    });
  }

  /** Define permissões individuais de um usuário (cria/atualiza seu perfil personalizado). */
  @Put(':membershipId/permissions')
  @Perms('users.manage')
  @ZBody(rolePerms)
  async setPermissions(@Ctx() ctx: RequestContext, @Param('membershipId') id: string, @Body() body: z.infer<typeof rolePerms>) {
    const m = await this.prisma.membership.findFirst({ where: { id, tenantId: ctx.tenantId }, include: { role: true, user: true } });
    if (!m) throw new NotFound('Usuário');
    if (m.userId === ctx.userId) throw new BusinessError('SELF_EDIT', 'Você não pode alterar as próprias permissões');
    if (m.role.key === 'owner') throw new Forbidden('As permissões do proprietário não podem ser alteradas');
    await this.plans.assertFeature(ctx.tenantId, 'advanced_permissions');
    return this.prisma.tx(async (tx) => {
      const roleId = await applyPersonalRole(tx, ctx, m.user.name, body.permissions, m.role);
      await tx.membership.update({ where: { id }, data: { roleId } });
      await this.audit.log(ctx, 'user.permissions', 'membership', id, { permissions: body.permissions }, tx);
      return { ok: true };
    });
  }

  /** Redefine o 2FA de um usuário que perdeu o celular e os códigos de recuperação. */
  @Post(':membershipId/reset-mfa')
  @Perms('users.manage')
  async resetMfa(@Ctx() ctx: RequestContext, @Param('membershipId') id: string) {
    const m = await this.prisma.membership.findFirst({ where: { id, tenantId: ctx.tenantId }, include: { role: true, user: true } });
    if (!m) throw new NotFound('Usuário');
    if (m.userId === ctx.userId) throw new BusinessError('SELF_EDIT', 'Use Configurações › Segurança para a sua própria conta');
    if (m.role.key === 'owner') throw new Forbidden('O 2FA do proprietário só pode ser redefinido pelo suporte da plataforma');
    if (m.user.isPlatformAdmin) throw new Forbidden('Usuário administrador da plataforma: redefinição apenas pelo suporte');
    await this.prisma.tx(async (tx) => {
      await tx.user.update({ where: { id: m.userId }, data: { mfaEnabled: false, mfaSecret: null, mfaPendingSecret: null, mfaRecoveryCodes: [], mfaLastUsedStep: null, mfaEnabledAt: null } });
      await tx.userSession.updateMany({ where: { userId: m.userId, revokedAt: null }, data: { revokedAt: new Date() } });
    });
    await this.audit.log(ctx, 'user.mfa_reset', 'membership', id, { user: m.user.email });
    return { ok: true };
  }

  @Patch(':membershipId')
  @Perms('users.manage')
  @ZBody(updateMember)
  async update(@Ctx() ctx: RequestContext, @Param('membershipId') id: string, @Body() body: z.infer<typeof updateMember>) {
    const m = await this.prisma.membership.findFirst({ where: { id, tenantId: ctx.tenantId }, include: { role: true } });
    if (!m) throw new NotFound('Usuário');
    if (m.userId === ctx.userId) throw new BusinessError('SELF_EDIT', 'Você não pode alterar o próprio perfil ou status');
    if (m.role.key === 'owner') throw new Forbidden('O proprietário não pode ser alterado por aqui');
    let roleId: string | undefined;
    if (body.roleKey) {
      if (body.roleKey === 'owner' || body.roleKey.startsWith(PERSONAL_PREFIX)) throw new Forbidden('Este perfil não pode ser atribuído por aqui');
      const role = await this.prisma.role.findUnique({ where: { tenantId_key: { tenantId: ctx.tenantId, key: body.roleKey } } });
      if (!role) throw new NotFound('Perfil');
      roleId = role.id;
    }
    if (body.active === true && !m.active) await this.plans.assertUserLimit(ctx.tenantId);
    const updated = await this.prisma.membership.update({ where: { id }, data: { roleId, active: body.active } });
    if (body.active === false) {
      await this.prisma.userSession.updateMany({ where: { userId: m.userId, activeTenantId: ctx.tenantId, revokedAt: null }, data: { revokedAt: new Date() } });
    }
    await this.audit.log(ctx, 'user.update', 'membership', id, body);
    return updated;
  }
}

@ApiTags('Usuários e permissões')
@Controller('roles')
export class RolesController {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly plans: PlanService) {}

  @Get('permissions')
  catalog() {
    return Object.entries(PERMISSIONS).map(([key, description]) => ({ key, description }));
  }

  @Get()
  @Perms('users.manage')
  list(@Ctx() ctx: RequestContext) {
    return this.prisma.role
      .findMany({ where: { tenantId: ctx.tenantId }, include: { permissions: true }, orderBy: { createdAt: 'asc' } })
      .then((roles) => roles.map((r) => ({ id: r.id, key: r.key, name: r.name, isSystem: r.isSystem, personal: r.key.startsWith(PERSONAL_PREFIX), permissions: r.permissions.map((p) => p.permissionKey) })));
  }

  @Post()
  @Perms('users.manage')
  @ZBody(createRole)
  async create(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof createRole>) {
    await this.plans.assertFeature(ctx.tenantId, 'advanced_permissions');
    const role = await this.prisma.role.create({
      data: { tenantId: ctx.tenantId, key: body.key, name: body.name, permissions: { create: body.permissions.map((permissionKey) => ({ permissionKey })) } },
    });
    await this.audit.log(ctx, 'role.create', 'role', role.id, body);
    return role;
  }

  @Put(':id/permissions')
  @Perms('users.manage')
  @ZBody(rolePerms)
  async setPermissions(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: z.infer<typeof rolePerms>) {
    await this.plans.assertFeature(ctx.tenantId, 'advanced_permissions');
    const role = await this.prisma.role.findFirst({ where: { id, tenantId: ctx.tenantId } });
    if (!role) throw new NotFound('Perfil');
    if (role.key === 'owner') throw new Forbidden('As permissões do Proprietário não podem ser reduzidas');
    await this.prisma.tx(async (tx) => {
      await tx.rolePermission.deleteMany({ where: { roleId: id } });
      await tx.rolePermission.createMany({ data: body.permissions.map((permissionKey) => ({ roleId: id, permissionKey })) });
    });
    await this.audit.log(ctx, 'role.permissions', 'role', id, body);
    return { ok: true };
  }
}
