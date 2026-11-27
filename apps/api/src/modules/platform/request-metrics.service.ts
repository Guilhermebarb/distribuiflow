import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { PrismaService } from '../../prisma/prisma.service';
import { fingerprintOf } from './monitor.service';

/**
 * Acessos e velocidade da API (Painel da plataforma › Saúde).
 *  - Mede cada requisição (método, rota normalizada, status, tempo) em memória — custo desprezível.
 *  - A cada minuto soma no banco, agregado por hora (somas atômicas: vários processos podem gravar).
 *  - Guarda 30 dias. Nada de dados pessoais: sem IP, sem usuário, sem parâmetros.
 *  - /api/health (vigias) fica de fora para não poluir os números.
 */
export const LATENCY_BOUNDS = [50, 100, 200, 500, 1000, 2000, 5000]; // + 1 balde para > 5000 ms
export const SLOW_MS = 1000;
const FLUSH_MS = 60_000;
const KEEP_DAYS = 30;

type Bucket = { requests: number; e4: number; e5: number; totalMs: number; maxMs: number; buckets: number[] };
type Route = { count: number; totalMs: number; maxMs: number; slow: number; errors: number };

export const hourOf = (d: Date) => new Date(Math.floor(d.getTime() / 3600_000) * 3600_000);
export const bucketIndex = (ms: number) => { const i = LATENCY_BOUNDS.findIndex((b) => ms <= b); return i === -1 ? LATENCY_BOUNDS.length : i; };

/** Percentil aproximado pelo histograma (limite superior do balde onde o percentil cai). */
export function percentileFromBuckets(buckets: number[], p: number): number | null {
  const total = buckets.reduce((a, b) => a + b, 0);
  if (!total) return null;
  const target = Math.ceil(total * p);
  let acc = 0;
  for (let i = 0; i < buckets.length; i++) {
    acc += buckets[i];
    if (acc >= target) return i < LATENCY_BOUNDS.length ? LATENCY_BOUNDS[i] : LATENCY_BOUNDS[LATENCY_BOUNDS.length - 1] + 1;
  }
  return null;
}

const empty = (): Bucket => ({ requests: 0, e4: 0, e5: 0, totalMs: 0, maxMs: 0, buckets: Array(LATENCY_BOUNDS.length + 1).fill(0) });

@Injectable()
export class RequestMetricsService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Acessos');
  private hours = new Map<number, Bucket>();
  private routes = new Map<string, Route>(); // chave: hora|método|rota
  private timer?: NodeJS.Timeout;
  private lastCleanup = 0;
  constructor(private readonly prisma: PrismaService) {}

  onModuleInit() {
    if (process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => this.flush().catch((e) => this.log.warn(`Gravação das métricas falhou: ${e?.message}`)), FLUSH_MS);
    this.timer.unref();
  }
  async onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    await this.flush().catch(() => undefined);
  }

  /** Middleware Express: registra ao terminar a resposta. */
  middleware() {
    return (req: Request, res: Response, next: NextFunction) => {
      const start = process.hrtime.bigint();
      res.on('finish', () => {
        const path = (req.originalUrl || req.url || '').split('?')[0];
        if (!path.startsWith('/api/') || path === '/api/health') return;
        this.record(req.method, path, res.statusCode, Number(process.hrtime.bigint() - start) / 1e6);
      });
      next();
    };
  }

  record(method: string, rawPath: string, status: number, ms: number, at = new Date()) {
    const hour = hourOf(at).getTime();
    const b = this.hours.get(hour) ?? empty();
    b.requests++; b.totalMs += ms; b.maxMs = Math.max(b.maxMs, ms); b.buckets[bucketIndex(ms)]++;
    if (status >= 500) b.e5++; else if (status >= 400) b.e4++;
    this.hours.set(hour, b);
    const { normalizedPath } = fingerprintOf(method, rawPath, '');
    const key = `${hour}|${method}|${normalizedPath.slice(0, 200)}`;
    const r = this.routes.get(key) ?? { count: 0, totalMs: 0, maxMs: 0, slow: 0, errors: 0 };
    r.count++; r.totalMs += ms; r.maxMs = Math.max(r.maxMs, ms); if (ms > SLOW_MS) r.slow++; if (status >= 500) r.errors++;
    this.routes.set(key, r);
  }

  /** Soma o que está em memória no banco (atômico) e limpa a memória. */
  async flush() {
    const hours = this.hours; const routes = this.routes;
    this.hours = new Map(); this.routes = new Map();
    for (const [h, b] of hours) {
      const hour = new Date(h);
      await this.prisma.$executeRaw`
        INSERT INTO "request_metrics" ("hour","requests","errors4xx","errors5xx","totalMs","maxMs","buckets")
        VALUES (${hour}, ${b.requests}, ${b.e4}, ${b.e5}, ${Math.round(b.totalMs)}, ${Math.round(b.maxMs)}, ${b.buckets}::int[])
        ON CONFLICT ("hour") DO UPDATE SET
          "requests" = "request_metrics"."requests" + EXCLUDED."requests",
          "errors4xx" = "request_metrics"."errors4xx" + EXCLUDED."errors4xx",
          "errors5xx" = "request_metrics"."errors5xx" + EXCLUDED."errors5xx",
          "totalMs" = "request_metrics"."totalMs" + EXCLUDED."totalMs",
          "maxMs" = GREATEST("request_metrics"."maxMs", EXCLUDED."maxMs"),
          "buckets" = ARRAY(SELECT a + b FROM unnest("request_metrics"."buckets", EXCLUDED."buckets") AS t(a, b))`;
    }
    for (const [key, r] of routes) {
      const [h, method, ...rest] = key.split('|');
      const path = rest.join('|');
      await this.prisma.$executeRaw`
        INSERT INTO "request_route_metrics" ("hour","method","path","count","totalMs","maxMs","slow","errors")
        VALUES (${new Date(Number(h))}, ${method}, ${path}, ${r.count}, ${Math.round(r.totalMs)}, ${Math.round(r.maxMs)}, ${r.slow}, ${r.errors})
        ON CONFLICT ("hour","method","path") DO UPDATE SET
          "count" = "request_route_metrics"."count" + EXCLUDED."count",
          "totalMs" = "request_route_metrics"."totalMs" + EXCLUDED."totalMs",
          "maxMs" = GREATEST("request_route_metrics"."maxMs", EXCLUDED."maxMs"),
          "slow" = "request_route_metrics"."slow" + EXCLUDED."slow",
          "errors" = "request_route_metrics"."errors" + EXCLUDED."errors"`;
    }
    if (Date.now() - this.lastCleanup > 6 * 3600_000) {
      this.lastCleanup = Date.now();
      const cutoff = new Date(Date.now() - KEEP_DAYS * 86400_000);
      await this.prisma.$executeRaw`DELETE FROM "request_metrics" WHERE "hour" < ${cutoff}`;
      await this.prisma.$executeRaw`DELETE FROM "request_route_metrics" WHERE "hour" < ${cutoff}`;
    }
  }

  /** Resumo para o painel: últimas 24 h hora a hora, totais de 24 h e 7 dias, rotas mais lentas e mais usadas. */
  async summary(now = new Date()) {
    const since24 = new Date(hourOf(now).getTime() - 23 * 3600_000);
    const since7d = new Date(now.getTime() - 7 * 86400_000);
    const [rows24, rows7d, routes] = await Promise.all([
      this.prisma.requestMetric.findMany({ where: { hour: { gte: since24 } }, orderBy: { hour: 'asc' } }),
      this.prisma.requestMetric.findMany({ where: { hour: { gte: since7d } } }),
      this.prisma.$queryRaw<{ method: string; path: string; count: bigint; totalMs: bigint; maxMs: number; slow: bigint; errors: bigint }[]>`
        SELECT "method","path", SUM("count")::bigint AS "count", SUM("totalMs")::bigint AS "totalMs", MAX("maxMs") AS "maxMs",
               SUM("slow")::bigint AS "slow", SUM("errors")::bigint AS "errors"
        FROM "request_route_metrics" WHERE "hour" >= ${since7d}
        GROUP BY "method","path"`,
    ]);
    // Inclui o que ainda não foi gravado (até 1 min) para o painel ficar em dia.
    const live = [...this.hours.entries()].map(([h, b]) => ({ hour: new Date(h), requests: b.requests, errors4xx: b.e4, errors5xx: b.e5, totalMs: BigInt(Math.round(b.totalMs)), maxMs: Math.round(b.maxMs), buckets: b.buckets }));
    const merge = (rows: typeof rows24) => {
      const m = new Map<number, (typeof rows24)[number]>();
      for (const r of [...rows, ...live]) {
        const k = r.hour.getTime(); const cur = m.get(k);
        if (!cur) { m.set(k, { ...r, buckets: [...r.buckets] }); continue; }
        cur.requests += r.requests; cur.errors4xx += r.errors4xx; cur.errors5xx += r.errors5xx; cur.totalMs += r.totalMs;
        cur.maxMs = Math.max(cur.maxMs, r.maxMs); cur.buckets = cur.buckets.map((v, i) => v + (r.buckets[i] ?? 0));
      }
      return [...m.values()].sort((a, b) => a.hour.getTime() - b.hour.getTime());
    };
    const total = (rows: typeof rows24) => {
      const buckets = Array(LATENCY_BOUNDS.length + 1).fill(0) as number[];
      let requests = 0, e5 = 0, e4 = 0, totalMs = 0;
      for (const r of rows) { requests += r.requests; e5 += r.errors5xx; e4 += r.errors4xx; totalMs += Number(r.totalMs); r.buckets.forEach((v, i) => { buckets[i] += v; }); }
      return { requests, errors5xx: e5, errors4xx: e4, avgMs: requests ? Math.round(totalMs / requests) : null, p95Ms: percentileFromBuckets(buckets, 0.95) };
    };
    const h24 = merge(rows24).filter((r) => r.hour >= since24);
    const all7 = merge(rows7d);
    const routeRows = routes.map((r) => ({ method: r.method, path: r.path, count: Number(r.count), avgMs: Number(r.count) ? Math.round(Number(r.totalMs) / Number(r.count)) : 0, maxMs: r.maxMs, slow: Number(r.slow), errors: Number(r.errors) }));
    // Consultas mais lentas do banco (pg_stat_statements; texto já vem sem valores, só com $1, $2…).
    let slowQueries: { calls: number; meanMs: number; maxMs: number; query: string }[] = [];
    try {
      const rows = await this.prisma.$queryRaw<{ calls: bigint; mean: number; max: number; query: string }[]>`
        SELECT calls, mean_exec_time AS mean, max_exec_time AS max, left(regexp_replace(query, '[[:space:]]+', ' ', 'g'), 220) AS query
        FROM pg_stat_statements
        WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
          AND calls >= 5 AND query NOT LIKE '<insufficient%' AND query NOT ILIKE '%pg_stat_statements%'
        ORDER BY mean_exec_time DESC LIMIT 6`;
      slowQueries = rows.map((r) => ({ calls: Number(r.calls), meanMs: Math.round(r.mean * 10) / 10, maxMs: Math.round(r.max), query: r.query }));
    } catch { /* extensão não carregada neste ambiente */ }
    return {
      slowQueries,
      hourly: h24.map((r) => ({ hour: r.hour, requests: r.requests, errors: r.errors5xx, avgMs: r.requests ? Math.round(Number(r.totalMs) / r.requests) : null, p95Ms: percentileFromBuckets(r.buckets, 0.95) })),
      last24h: total(h24),
      last7d: total(all7),
      peakHour: h24.reduce<{ hour: Date; requests: number } | null>((a, r) => (!a || r.requests > a.requests ? { hour: r.hour, requests: r.requests } : a), null),
      slowestRoutes: routeRows.filter((r) => r.count >= 5).sort((a, b) => b.avgMs - a.avgMs).slice(0, 8),
      busiestRoutes: [...routeRows].sort((a, b) => b.count - a.count).slice(0, 8),
    };
  }
}
