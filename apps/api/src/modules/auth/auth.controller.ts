import { Body, Controller, Delete, Get, HttpCode, Param, Post, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { AuthOnly, Ctx, Public, RequestContext } from '../../common/context';
import { ZBody } from '../../common/zod';
import { AuthService } from './auth.service';
import { weakPasswordReason } from '../../common/passwords';
import { SiteMetricsService } from '../platform/site-metrics.service';
import { ReferralsService } from '../billing/referrals';
import { CSRF_COOKIE, SESSION_COOKIE } from './auth.guard';

const password = z
  .string()
  .min(8, 'A senha deve ter ao menos 8 caracteres')
  .max(128)
  .regex(/[A-Za-z]/, 'A senha deve conter letras')
  .regex(/\d/, 'A senha deve conter números')
  .superRefine((v, c) => { const why = weakPasswordReason(v); if (why) c.addIssue({ code: z.ZodIssueCode.custom, message: why }); });

const registerSchema = z.object({
  company: z.object({
    legalName: z.string().min(2).max(150),
    tradeName: z.string().max(150).optional(),
    document: z.string().max(20).optional(),
    segment: z.string().max(60).optional(),
    email: z.string().email().optional(),
    phone: z.string().max(20).optional(),
  }),
  owner: z.object({ name: z.string().min(2).max(120), email: z.string().email(), password }),
  /** Versão dos Termos/Política que o usuário marcou como lida e aceita. */
  termsVersion: z.string().min(1).max(20),
  /** Como a empresa vende (adapta o menu). Opcional: sem escolha, tudo fica ligado. */
  modules: z.object({ counter: z.boolean(), delivery: z.boolean(), wholesale: z.boolean(), field: z.boolean() })
    .refine((m) => m.counter || m.delivery || m.wholesale || m.field, 'Escolha pelo menos um jeito de vender').optional(),
  /** De onde veio o cadastro (utm_source/origem do site), só para a contagem agregada. */
  source: z.string().max(40).optional(),
  /** Código do Indique e ganhe (?indicacao=), quando a empresa veio por indicação. */
  referralCode: z.string().max(20).optional(),
});
const termsSchema = z.object({ version: z.string().min(1).max(20) });
const loginSchema = z.object({ email: z.string().email(), password: z.string().min(1).max(128), tenantId: z.string().optional() });
const forgotSchema = z.object({ email: z.string().email() });
const resetSchema = z.object({ token: z.string().min(10).max(200), password });
const changeSchema = z.object({ currentPassword: z.string().min(1), newPassword: password });
const switchSchema = z.object({ tenantId: z.string().min(1) });
const mfaVerifySchema = z.object({ mfaToken: z.string().min(20).max(200), code: z.string().min(6).max(20) });
const mfaCodeSchema = z.object({ code: z.string().regex(/^\s*\d{3}\s?\d{3}\s*$/, 'Informe os 6 dígitos do aplicativo') });
const mfaConfirmSchema = z.object({ password: z.string().min(1).max(128), code: z.string().min(6).max(20) });

@ApiTags('Autenticação')
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService, private readonly site: SiteMetricsService, private readonly referrals: ReferralsService) {}

  private setCookies(res: Response, token: string, expiresAt: Date) {
    const secure = process.env.COOKIE_SECURE === 'true';
    res.cookie(SESSION_COOKIE, token, { httpOnly: true, secure, sameSite: 'lax', expires: expiresAt, path: '/' });
    res.cookie(CSRF_COOKIE, randomBytes(24).toString('base64url'), { httpOnly: false, secure, sameSite: 'lax', expires: expiresAt, path: '/' });
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('register')
  @ZBody(registerSchema)
  async register(@Body() body: z.infer<typeof registerSchema>, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.auth.register(body, { ip: req.ip });
    await this.site.recordSignup(body.source);
    const s = await this.auth.login(body.owner.email, body.owner.password, { ip: req.ip, userAgent: req.headers['user-agent'] });
    if (s.mfaRequired) throw new Error('Conta recém-criada não pode ter 2FA');
    if (body.referralCode && s.activeTenantId) await this.referrals.attachOnSignup(s.activeTenantId, body.referralCode, body.company.document);
    this.setCookies(res, s.token, s.expiresAt);
    return { ok: true, tenantId: s.activeTenantId, ...(req.headers['x-client'] === 'api' ? { token: s.token } : {}) };
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('login')
  @HttpCode(200)
  @ZBody(loginSchema)
  async login(@Body() body: z.infer<typeof loginSchema>, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const s = await this.auth.login(body.email, body.password, { ip: req.ip, userAgent: req.headers['user-agent'], tenantId: body.tenantId });
    // Com 2FA: nenhuma sessão ainda — o cliente envia o código para /auth/mfa/verify.
    if (s.mfaRequired) return { ok: true, mfaRequired: true, mfaToken: s.mfaToken, expiresAt: s.expiresAt };
    this.setCookies(res, s.token, s.expiresAt);
    // O token só é devolvido no corpo para clientes de API explícitos (header x-client: api).
    return { ok: true, tenantId: s.activeTenantId, ...(req.headers['x-client'] === 'api' ? { token: s.token } : {}) };
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('mfa/verify')
  @HttpCode(200)
  @ZBody(mfaVerifySchema)
  async mfaVerify(@Body() body: z.infer<typeof mfaVerifySchema>, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const s = await this.auth.verifyMfa(body.mfaToken, body.code, { ip: req.ip, userAgent: req.headers['user-agent'] });
    this.setCookies(res, s.token, s.expiresAt);
    return { ok: true, tenantId: s.activeTenantId, remainingRecoveryCodes: s.remainingRecoveryCodes, ...(req.headers['x-client'] === 'api' ? { token: s.token } : {}) };
  }

  @AuthOnly()
  @Get('mfa')
  mfaStatus(@Ctx() ctx: RequestContext) {
    return this.auth.mfaStatus(ctx.userId);
  }

  @AuthOnly()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('mfa/setup')
  @HttpCode(200)
  mfaSetup(@Ctx() ctx: RequestContext) {
    return this.auth.mfaSetup(ctx.userId);
  }

  @AuthOnly()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('mfa/enable')
  @HttpCode(200)
  @ZBody(mfaCodeSchema)
  mfaEnable(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof mfaCodeSchema>) {
    return this.auth.mfaEnable(ctx.userId, body.code, ctx);
  }

  @AuthOnly()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('mfa/disable')
  @HttpCode(200)
  @ZBody(mfaConfirmSchema)
  mfaDisable(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof mfaConfirmSchema>) {
    return this.auth.mfaDisable(ctx.userId, body.password, body.code, ctx);
  }

  @AuthOnly()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('mfa/recovery-codes')
  @HttpCode(200)
  @ZBody(mfaConfirmSchema)
  mfaRecoveryCodes(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof mfaConfirmSchema>) {
    return this.auth.mfaRegenerateCodes(ctx.userId, body.password, body.code, ctx);
  }

  @AuthOnly()
  @Post('logout')
  @HttpCode(200)
  async logout(@Ctx() ctx: RequestContext, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(ctx.sessionId);
    res.clearCookie(SESSION_COOKIE, { path: '/' });
    res.clearCookie(CSRF_COOKIE, { path: '/' });
    return { ok: true };
  }

  @AuthOnly()
  @Get('me')
  me(@Ctx() ctx: RequestContext) {
    return this.auth.me(ctx.userId, ctx.sessionId);
  }

  @AuthOnly()
  @Post('accept-terms')
  @HttpCode(200)
  @ZBody(termsSchema)
  acceptTerms(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof termsSchema>, @Req() req: Request) {
    return this.auth.acceptTerms(ctx.userId, body.version, { ip: req.ip, tenantId: ctx.tenantId });
  }

  @AuthOnly()
  @Post('switch-tenant')
  @HttpCode(200)
  @ZBody(switchSchema)
  async switchTenant(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof switchSchema>) {
    await this.auth.switchTenant(ctx.userId, ctx.sessionId, body.tenantId);
    return { ok: true };
  }

  @AuthOnly()
  @Get('sessions')
  sessions(@Ctx() ctx: RequestContext) {
    return this.auth.listSessions(ctx.userId).then((rows) => rows.map((r) => ({ ...r, current: r.id === ctx.sessionId })));
  }

  @AuthOnly()
  @Delete('sessions/:id')
  async revoke(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    await this.auth.revokeSession(ctx.userId, id);
    return { ok: true };
  }

  @AuthOnly()
  @Post('sessions/revoke-others')
  @HttpCode(200)
  async revokeOthers(@Ctx() ctx: RequestContext) {
    await this.auth.revokeOthers(ctx.userId, ctx.sessionId);
    return { ok: true };
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('forgot-password')
  @HttpCode(200)
  @ZBody(forgotSchema)
  async forgot(@Body() body: z.infer<typeof forgotSchema>) {
    await this.auth.forgotPassword(body.email);
    return { ok: true, message: 'Se o e-mail estiver cadastrado, você receberá as instruções.' };
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('reset-password')
  @HttpCode(200)
  @ZBody(resetSchema)
  async reset(@Body() body: z.infer<typeof resetSchema>) {
    await this.auth.resetPassword(body.token, body.password);
    return { ok: true };
  }

  @AuthOnly()
  @Post('change-password')
  @HttpCode(200)
  @ZBody(changeSchema)
  async change(@Ctx() ctx: RequestContext, @Body() body: z.infer<typeof changeSchema>) {
    await this.auth.changePassword(ctx.userId, ctx.sessionId, body.currentPassword, body.newPassword);
    return { ok: true };
  }
}
