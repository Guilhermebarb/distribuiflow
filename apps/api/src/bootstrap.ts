import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { JsonLogger } from './common/logger';
import { SecurityMonitorService } from './modules/platform/security-monitor';
import { RequestMetricsService } from './modules/platform/request-metrics.service';

export function buildOpenApi(app: INestApplication) {
  const config = new DocumentBuilder()
    .setTitle('DistribuiFlow API')
    .setDescription('API REST do ERP DistribuiFlow. Todas as rotas usam o prefixo /api. Autenticação por cookie de sessão (web, com token CSRF no header x-csrf-token) ou Bearer token (clientes de API: envie x-client: api no login).')
    .setVersion('0.1.0')
    .addBearerAuth()
    .build();
  return SwaggerModule.createDocument(app, config);
}

export async function createApp(opts: { logger?: boolean } = {}): Promise<INestApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: true, // necessário para validar assinatura de webhooks
    logger: opts.logger === false ? false : new JsonLogger(),
  });
  app.setGlobalPrefix('api');
  // Quantos proxies confiáveis ficam na frente da API (para obter o IP real do cliente):
  // Docker padrão = 2 (proxy HTTPS → Next.js → API). Errar este número faz o rate limit agrupar usuários.
  app.set('trust proxy', Number(process.env.TRUST_PROXY ?? 1));
  // Primeiro: correlação, bloqueio temporário de varreduras e registro de eventos de segurança.
  app.use(app.get(SecurityMonitorService).middleware());
  // Acessos e velocidade (agregados por hora, sem dados pessoais) para o Painel da plataforma › Saúde.
  app.use(app.get(RequestMetricsService).middleware());
  app.use(helmet());
  app.use(cookieParser());
  app.useBodyParser('json', { limit: '6mb' });
  app.enableCors({ origin: (process.env.WEB_ORIGIN ?? 'http://localhost:3000').split(','), credentials: true });
  app.enableShutdownHooks();

  const doc = buildOpenApi(app);
  if (process.env.NODE_ENV !== 'production' || process.env.EXPOSE_DOCS === 'true') SwaggerModule.setup('api/docs', app, doc);
  return app;
}
