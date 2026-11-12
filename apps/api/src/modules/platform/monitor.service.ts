import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PrismaService } from '../../prisma/prisma.service';
import { MailService } from '../auth/mail.service';

/**
 * Saúde do sistema: erros internos agrupados, estado do servidor (gravado por scripts/watchdog.sh)
 * e alertas por e-mail para os administradores da plataforma.
 *  - Erro NOVO (impressão digital nunca vista ou que voltou após "resolvido") → e-mail.
 *  - Problema no servidor (Docker, contêiner, disco, backup) ou vigia parado → e-mail, no máximo a cada 6 h por problema.
 * Se a própria API cair, o aviso vem do vigia externo do GitHub (.github/workflows/monitor.yml).
 */
export const MONITOR_KEY = 'monitor';
const STALE_MINUTES = 20;
const HOST_ALERT_EVERY_MS = 6 * 3600_000;

export interface HostStatus {
  checkedAt: string; docker: boolean; services: Record<string, boolean>; apiHealthy: boolean;
  diskPercent: number | null; diskFreeGb: number | null; lastBackupAt: string | null; lastBackupBytes: number | null;
  restoreTestAt: string | null; restoreTestOk: boolean | null; actions: string[]; problems: string[]; warnings: string[];
}

/** Agrupa erros iguais: troca ids/números do caminho e da mensagem por marcadores. */
export function fingerprintOf(method: string, path: string, message: string) {
  const p = path.split('/').map((seg) => (/^[a-z0-9]{20,}$/i.test(seg) || /^\d+$/.test(seg) || /^[0-9a-f-]{32,36}$/i.test(seg) ? ':id' : seg)).join('/');
  const m = message.replace(/\d+/g, '#').replace(/"[^"]*"/g, '"…"').slice(0, 160);
  return { normalizedPath: p, fingerprint: createHash('sha1').update(`${method} ${p} ${m}`).digest('hex') };
}

@Injectable()
export class MonitorService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Saúde');
  private timer?: NodeJS.Timeout;
  readonly startedAt = new Date();
  constructor(private readonly prisma: PrismaService, private readonly mail: MailService) {}

  onModuleInit() {
    if (process.env.NODE_ENV === 'test' || process.env.MONITOR_SCHEDULER === 'off') return;
    this.timer = setInterval(() => this.runScheduled().catch((e) => this.log.error(`Rotina de saúde falhou: ${e?.message}`)), 10 * 60_000);
    this.timer.unref();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  private async runScheduled() {
    const [{ locked }] = await this.prisma.$queryRaw<{ locked: boolean }[]>`SELECT pg_try_advisory_lock(424243) AS locked`;
    if (!locked) return;
    try { await this.checkAndAlert(); } finally { await this.prisma.$queryRaw`SELECT pg_advisory_unlock(424243)`; }
  }

  /** Chamado pelo filtro de exceções para cada erro 500 (nunca lança). */
  async recordError(e: { method: string; path: string; message: string; errorId: string; tenantId?: string | null }) {
    try {
      const { normalizedPath, fingerprint } = fingerprintOf(e.method, e.path, e.message);
      // Uma única operação atômica: erros iguais simultâneos somam certo (sem corrida "ler e depois gravar").
      // Se o erro voltou depois de marcado como resolvido, conta como novo (avisa de novo).
      await this.prisma.$executeRaw`
        INSERT INTO "error_events" ("id", "fingerprint", "method", "path", "message", "lastErrorId", "lastTenantId")
        VALUES (${randomUUID()}, ${fingerprint}, ${e.method}, ${normalizedPath}, ${e.message.slice(0, 500)}, ${e.errorId}, ${e.tenantId ?? null})
        ON CONFLICT ("fingerprint") DO UPDATE SET
          "count" = "error_events"."count" + 1,
          "lastSeenAt" = CURRENT_TIMESTAMP,
          "lastErrorId" = EXCLUDED."lastErrorId",
          "lastTenantId" = EXCLUDED."lastTenantId",
          "notifiedAt" = CASE WHEN "error_events"."resolvedAt" IS NOT NULL THEN NULL ELSE "error_events"."notifiedAt" END,
          "resolvedAt" = NULL`;
    } catch (err: any) {
      this.log.warn(`Não foi possível registrar o erro: ${err?.message}`);
    }
  }

  async hostStatus(): Promise<(HostStatus & { stale: boolean }) | null> {
    const file = process.env.MONITOR_STATUS_FILE;
    if (!file) return null;
    try {
      const s = JSON.parse(await readFile(file, 'utf8')) as HostStatus;
      return { ...s, stale: Date.now() - new Date(s.checkedAt).getTime() > STALE_MINUTES * 60_000 };
    } catch {
      return null;
    }
  }

  async summary() {
    const t0 = Date.now();
    let dbOk = true;
    try { await this.prisma.$queryRaw`SELECT 1`; } catch { dbOk = false; }
    const dbLatencyMs = Date.now() - t0;
    const [host, errors, last24h, cfg] = await Promise.all([
      this.hostStatus(),
      this.prisma.errorEvent.findMany({ where: { resolvedAt: null }, orderBy: { lastSeenAt: 'desc' }, take: 50 }),
      this.prisma.errorEvent.aggregate({ _sum: { count: true }, where: { lastSeenAt: { gte: new Date(Date.now() - 86400_000) } } }),
      this.prisma.platformSetting.findUnique({ where: { key: MONITOR_KEY } }),
    ]);
    const mem = process.memoryUsage();
    return {
      api: { ok: true, startedAt: this.startedAt, uptimeMinutes: Math.round(process.uptime() / 60), node: process.version, memoryMb: Math.round(mem.rss / 1048576) },
      database: { ok: dbOk, latencyMs: dbLatencyMs },
      host: host ?? (process.env.MONITOR_STATUS_FILE ? { missing: true } : { notConfigured: true }),
      errors: errors.map((e) => ({ id: e.id, method: e.method, path: e.path, message: e.message, count: e.count, firstSeenAt: e.firstSeenAt, lastSeenAt: e.lastSeenAt, lastErrorId: e.lastErrorId, notified: !!e.notifiedAt })),
      errorsLast24h: last24h._sum.count ?? 0,
      lastAlertAt: (cfg?.value as any)?.lastAlertAt ?? null,
    };
  }

  async resolve(id: string) {
    await this.prisma.errorEvent.updateMany({ where: { id }, data: { resolvedAt: new Date() } });
    return { ok: true };
  }

  private async admins() {
    return this.prisma.user.findMany({ where: { isPlatformAdmin: true, active: true }, select: { email: true } });
  }

  async sendTest() {
    const to = await this.admins();
    for (const a of to) await this.mail.sendOrThrow(a.email, 'DistribuiFlow — teste de alerta', 'Este é um teste dos alertas de saúde do DistribuiFlow. Se você recebeu, os avisos de erro e de servidor chegarão neste e-mail.');
    return { ok: true, sentTo: to.length };
  }

  /** Verifica erros novos e o estado do servidor; envia um único e-mail com o que precisa de atenção. */
  async checkAndAlert(now = new Date()) {
    const lines: string[] = [];
    const fresh = await this.prisma.errorEvent.findMany({ where: { notifiedAt: null, resolvedAt: null }, orderBy: { firstSeenAt: 'asc' }, take: 20 });
    if (fresh.length) {
      lines.push(`Erros novos no sistema (${fresh.length}):`);
      for (const e of fresh) lines.push(`  • ${e.method} ${e.path} — ${e.message.slice(0, 160)} (${e.count}x; código ${e.lastErrorId ?? '-'})`);
      lines.push('');
    }

    const cfgRow = await this.prisma.platformSetting.findUnique({ where: { key: MONITOR_KEY } });
    const cfg = (cfgRow?.value ?? {}) as { hostAlerts?: Record<string, string>; lastAlertAt?: string };
    const hostAlerts = { ...(cfg.hostAlerts ?? {}) };
    const host = await this.hostStatus();
    const hostIssues: string[] = [];
    if (process.env.MONITOR_STATUS_FILE) {
      if (!host) hostIssues.push('O vigia do servidor (scripts/watchdog.sh) não gravou o estado: verifique o agendamento no cron.');
      else {
        if (host.stale) hostIssues.push(`O vigia do servidor não roda desde ${new Date(host.checkedAt).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}.`);
        hostIssues.push(...host.problems);
      }
    }
    const due = hostIssues.filter((p) => !hostAlerts[p] || now.getTime() - new Date(hostAlerts[p]).getTime() > HOST_ALERT_EVERY_MS);
    if (due.length) {
      lines.push('Servidor:');
      for (const p of due) { lines.push(`  • ${p}`); hostAlerts[p] = now.toISOString(); }
      lines.push('');
    }
    if (host?.actions?.length) {
      lines.push('Corrigido automaticamente pelo vigia:');
      for (const a of host.actions) lines.push(`  • ${a}`);
      lines.push('');
    }
    // Problemas resolvidos saem da lista (voltam a avisar se reaparecerem).
    for (const k of Object.keys(hostAlerts)) if (!hostIssues.includes(k)) delete hostAlerts[k];

    if (lines.length) {
      const body = `${lines.join('\n')}\nDetalhes em Painel da plataforma › Saúde: ${(process.env.APP_PUBLIC_URL ?? '').replace(/\/$/, '')}/plataforma#saude`;
      const subject = due.length ? 'DistribuiFlow — atenção no servidor' : 'DistribuiFlow — erro novo no sistema';
      for (const a of await this.admins()) await this.mail.send(a.email, subject, body).catch(() => undefined);
      if (fresh.length) await this.prisma.errorEvent.updateMany({ where: { id: { in: fresh.map((e) => e.id) } }, data: { notifiedAt: now } });
      cfg.lastAlertAt = now.toISOString();
    }
    const value = { ...cfg, hostAlerts };
    await this.prisma.platformSetting.upsert({ where: { key: MONITOR_KEY }, update: { value: value as any }, create: { key: MONITOR_KEY, value: value as any } });
    return { alerted: lines.length > 0, newErrors: fresh.length, hostIssues: due.length };
  }
}
