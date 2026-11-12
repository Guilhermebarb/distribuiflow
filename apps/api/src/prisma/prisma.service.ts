import { CallHandler, ExecutionContext, Global, Injectable, Module, NestInterceptor, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { AsyncLocalStorage } from 'node:async_hooks';
import { Observable } from 'rxjs';

export type Tx = Prisma.TransactionClient;

/**
 * Empresa da requisição em andamento (preenchida pelo TenantContextInterceptor nas rotas de empresa).
 * O banco usa esse valor nas regras de segurança por linha (RLS): com empresa marcada, cada tabela
 * com "tenantId" só mostra e só aceita gravar linhas dessa empresa — mesmo que um filtro falte no código.
 */
export const tenantContext = new AsyncLocalStorage<{ tenantId?: string; inTx?: boolean }>();

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  constructor() {
    super();
    const base = this;
    // Toda consulta feita por um modelo, fora de transação e com empresa marcada, roda numa transação curta
    // que antes grava "app.tenant_id" (válido só nessa transação: nada vaza para outra requisição).
    return this.$extends({
      query: {
        $allModels: {
          async $allOperations({ args, query }) {
            const store = tenantContext.getStore();
            if (!store?.tenantId || store.inTx) return query(args);
            const [, result] = await base.$transaction([base.$executeRaw`SELECT set_config('app.tenant_id', ${store.tenantId}, true)`, query(args)]);
            return result;
          },
        },
      },
    }) as unknown as PrismaService;
  }

  async onModuleInit() {
    await this.$connect();
  }
  async onModuleDestroy() {
    await this.$disconnect();
  }

  /** Transação para operações financeiras/estoque. Com empresa marcada, a transação inteira usa a mesma marca. */
  tx<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    const store = tenantContext.getStore();
    return this.$transaction(async (tx) => {
      if (store?.tenantId) await tx.$executeRaw`SELECT set_config('app.tenant_id', ${store.tenantId}, true)`;
      return tenantContext.run({ ...store, inTx: true }, () => fn(tx));
    }, { timeout: 20_000, maxWait: 10_000 });
  }
}

/** Marca a empresa da requisição (depois do AuthGuard) para toda a execução da rota. */
@Injectable()
export class TenantContextInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const tenantId: string | undefined = context.switchToHttp().getRequest()?.ctx?.tenantId || undefined;
    if (!tenantId) return next.handle();
    return new Observable((subscriber) => tenantContext.run({ tenantId }, () => next.handle().subscribe(subscriber)));
  }
}

@Global()
@Module({ providers: [PrismaService], exports: [PrismaService] })
export class PrismaModule {}
