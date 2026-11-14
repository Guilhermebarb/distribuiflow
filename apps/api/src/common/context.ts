import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { PermissionKey } from '@distribuiflow/shared';

export interface RequestContext {
  userId: string;
  userName: string;
  sessionId: string;
  tenantId: string; // vazio apenas em rotas @AuthOnly / @PlatformAdmin
  permissions: Set<string>;
  roleKey?: string;
  isPlatformAdmin: boolean;
  ip?: string;
  /** Preenchido quando a requisição vem de uma chave de API (integração), e não de uma pessoa logada. */
  apiKeyId?: string;
}

export const IS_PUBLIC = 'df:public';
export const AUTH_ONLY = 'df:authOnly';
export const PLATFORM_ADMIN = 'df:platformAdmin';
export const PERMS = 'df:perms';

/** Rota sem autenticação. */
export const Public = () => SetMetadata(IS_PUBLIC, true);
/** Exige sessão, mas não empresa ativa. */
export const AuthOnly = () => SetMetadata(AUTH_ONLY, true);
/** Rota que continua liberada com a empresa suspensa (ex.: regularizar a assinatura). */
export const ALLOW_SUSPENDED = 'df:allowSuspended';
export const AllowSuspended = () => SetMetadata(ALLOW_SUSPENDED, true);
/** Recurso que depende do plano contratado (ex.: 'integrations'). */
export const FEATURE = 'df:feature';
export const Feature = (key: string) => SetMetadata(FEATURE, key);
/** Exclusiva do administrador da plataforma (sem acesso a dados das empresas). */
export const PlatformAdmin = () => SetMetadata(PLATFORM_ADMIN, true);
/** Exige TODAS as permissões listadas (verificação no servidor). */
export const Perms = (...perms: PermissionKey[]) => SetMetadata(PERMS, perms);

export const Ctx = createParamDecorator((_: unknown, ctx: ExecutionContext): RequestContext => {
  return ctx.switchToHttp().getRequest().ctx;
});

export function hasPerm(ctx: RequestContext, p: PermissionKey) {
  return ctx.permissions.has(p);
}
