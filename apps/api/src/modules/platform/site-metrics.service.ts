import { Body, Controller, HttpCode, Injectable, Post, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { z } from 'zod';
import { Public } from '../../common/context';
import { ZBody } from '../../common/zod';
import { PrismaService } from '../../prisma/prisma.service';

/**
 * Visitas do site e cadastros (Painel da plataforma › Saúde › "Site e cadastros").
 * Só contagens por dia, origem e página: sem cookies, sem IP, sem identificar ninguém.
 * Robôs (Google, ferramentas de monitoramento etc.) não contam.
 */
export const SITE_KINDS = ['visit', 'pageview', 'signup_click', 'signup'] as const;
export type SiteKind = (typeof SITE_KINDS)[number];
const KEEP_DAYS = 400;
const BOT_RE = /bot|crawl|spider|slurp|preview|monitor|uptime|lighthouse|headless|curl|wget|python|axios|node-fetch|facebookexternalhit|whatsapp\//i;

const KNOWN: [RegExp, string][] = [
  [/google\./, 'google'], [/bing\./, 'bing'], [/instagram\./, 'instagram'], [/(^|\.)l?\.?facebook\.|fb\.me|^m\.facebook/, 'facebook'],
  [/whatsapp|wa\.me/, 'whatsapp'], [/linkedin\.|lnkd\.in/, 'linkedin'], [/(^|\.)x\.com|t\.co$|twitter\./, 'x'],
  [/youtube\.|youtu\.be/, 'youtube'], [/statuspage\.io|uptimerobot/, 'status'], [/chatgpt|openai|perplexity|claude\.ai/, 'ia'],
];

/** Origem normalizada: utm_source/origem vence; depois o domínio de quem indicou; sem nada = "direto". */
export function normalizeSource(utm?: string | null, referrerHost?: string | null) {
  const u = (utm ?? '').toLowerCase().trim().replace(/[^a-z0-9._-]/g, '').slice(0, 30);
  if (u) {
    for (const [re, name] of KNOWN) if (re.test(u)) return name;
    return u;
  }
  const h = (referrerHost ?? '').toLowerCase().trim().replace(/^www\./, '').slice(0, 60);
  if (!h || /(^|\.)distribuiflow\.tech$/.test(h)) return 'direto';
  for (const [re, name] of KNOWN) if (re.test(h)) return name;
  return h;
}

/** Caminho sem parâmetros, só do site público. */
export function normalizePath(p?: string | null) {
  const path = String(p ?? '/').split(/[?#]/)[0].slice(0, 80);
  return /^\/[a-z0-9\-/]*$/i.test(path) ? path : '/outro';
}

const dayOf = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

@Injectable()
export class SiteMetricsService {
  private lastCleanup = 0;
  constructor(private readonly prisma: PrismaService) {}

  async record(kind: SiteKind, source: string, path: string, at = new Date()) {
    await this.prisma.$executeRaw`
      INSERT INTO "site_metrics" ("day","kind","source","path","count") VALUES (${dayOf(at)}::date, ${kind}, ${source}, ${path}, 1)
      ON CONFLICT ("day","kind","source","path") DO UPDATE SET "count" = "site_metrics"."count" + 1`;
    if (Date.now() - this.lastCleanup > 24 * 3600_000) {
      this.lastCleanup = Date.now();
      await this.prisma.$executeRaw`DELETE FROM "site_metrics" WHERE "day" < ${new Date(Date.now() - KEEP_DAYS * 86400_000)}::date`;
    }
  }

  /** Cadastro concluído (chamado pelo registro de empresa; nunca falha o cadastro). */
  async recordSignup(source?: string | null) {
    try { await this.record('signup', normalizeSource(source, null), '/cadastro'); } catch { /* métrica não pode atrapalhar o cadastro */ }
  }

  /** Últimos 30 dias: série diária, totais, origens, páginas e funil. */
  async summary(now = new Date()) {
    const since = new Date(dayOf(now).getTime() - 29 * 86400_000);
    const rows = await this.prisma.siteMetric.findMany({ where: { day: { gte: since } } });
    const days: Record<string, Record<SiteKind, number>> = {};
    for (let i = 0; i < 30; i++) {
      const k = new Date(since.getTime() + i * 86400_000).toISOString().slice(0, 10);
      days[k] = { visit: 0, pageview: 0, signup_click: 0, signup: 0 };
    }
    const totals: Record<SiteKind, number> = { visit: 0, pageview: 0, signup_click: 0, signup: 0 };
    const bySource = new Map<string, { visits: number; signups: number }>();
    const byPath = new Map<string, number>();
    for (const r of rows) {
      const k = r.day.toISOString().slice(0, 10);
      const kind = r.kind as SiteKind;
      if (days[k]) days[k][kind] += r.count;
      totals[kind] += r.count;
      if (kind === 'visit' || kind === 'signup') {
        const s = bySource.get(r.source) ?? { visits: 0, signups: 0 };
        if (kind === 'visit') s.visits += r.count; else s.signups += r.count;
        bySource.set(r.source, s);
      }
      if (kind === 'pageview') byPath.set(r.path, (byPath.get(r.path) ?? 0) + r.count);
    }
    const [tenants30, activeSubs] = await Promise.all([
      this.prisma.tenant.count({ where: { createdAt: { gte: since } } }),
      this.prisma.subscription.count({ where: { status: 'ACTIVE' } }),
    ]);
    const pct = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : null);
    return {
      daily: Object.entries(days).map(([day, v]) => ({ day, ...v })),
      totals,
      funnel: {
        visits: totals.visit, signupClicks: totals.signup_click, signups: totals.signup, companiesCreated: tenants30, activeSubscriptions: activeSubs,
        clickRate: pct(totals.signup_click, totals.visit), signupRate: pct(totals.signup, totals.visit),
      },
      sources: [...bySource.entries()].map(([source, v]) => ({ source, ...v })).sort((a, b) => b.visits - a.visits).slice(0, 12),
      pages: [...byPath.entries()].map(([path, views]) => ({ path, views })).sort((a, b) => b.views - a.views).slice(0, 12),
    };
  }
}

const eventSchema = z.object({
  kind: z.enum(['visit', 'pageview', 'signup_click']),
  path: z.string().max(200),
  utm: z.string().max(60).optional(),
  ref: z.string().max(120).optional(),
});

@ApiTags('Site')
@Controller('public')
export class SiteEventsController {
  constructor(private readonly site: SiteMetricsService) {}

  /** Batida do site (navigator.sendBeacon). Sempre 204; robôs e lixo são ignorados em silêncio. */
  @Public()
  @Throttle({ default: { limit: 40, ttl: 60_000 } })
  @Post('site-event')
  @HttpCode(204)
  @ZBody(eventSchema)
  async event(@Body() body: z.infer<typeof eventSchema>, @Req() req: Request) {
    if (BOT_RE.test(String(req.headers['user-agent'] ?? ''))) return;
    let refHost: string | null = null;
    try { refHost = body.ref ? new URL(body.ref).hostname : null; } catch { refHost = null; }
    await this.site.record(body.kind, normalizeSource(body.utm, refHost), normalizePath(body.path)).catch(() => undefined);
  }
}
