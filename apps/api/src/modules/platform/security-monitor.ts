import { Injectable, Logger } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { randomBytes } from 'node:crypto';
import { AuditService } from '../../common/audit.service';
import { MailService } from '../auth/mail.service';
import { PrismaService } from '../../prisma/prisma.service';

/**
 * Detecção de atividade suspeita (sem telas): registra eventos de segurança em JSON, guarda os relevantes na
 * auditoria (que é só-inclusão), avisa a administração por e-mail ao passar de limites e bloqueia
 * TEMPORARIAMENTE (15 min) quem varre o servidor em massa. Nunca registra senhas, tokens nem parâmetros.
 *
 * Severidades: low (negação isolada) · medium (padrão de ataque em uma requisição) · high (volume anormal).
 */
type Bucket = { start: number; denied: number; suspicious: number; alertedAt?: number; recorded: Set<string>; blockedUntil?: number };

const WINDOW_MS = 5 * 60_000;
const DENIED_ALERT = 40; // 401/403 em 5 min (mesmo IP)
const SUSPICIOUS_ALERT = 10; // sondagens/injeções em 5 min
const SUSPICIOUS_BLOCK = 30; // varredura em massa → bloqueio temporário
const BLOCK_MS = 15 * 60_000;
const ALERT_EVERY_MS = 60 * 60_000;
const MAX_ALERTS_PER_HOUR = 10;

/** Caminhos que nenhum usuário legítimo acessa (varreduras automáticas). */
const PROBE = /(\/\.env|\/\.git|\/\.aws|\/\.ssh|\/\.htaccess|wp-admin|wp-login|xmlrpc\.php|phpmyadmin|\.php(\?|$)|\/cgi-bin|\/etc\/passwd|\/actuator|server-status|\/vendor\/phpunit|\/\.DS_Store|\/config\.json$|\/backup\.(zip|sql|tar))/i;
/** Padrões clássicos de injeção/travessia na URL (decodificada). */
const ATTACK: [string, RegExp][] = [
  ['sql_injection', /(\bunion\b[\s\S]{0,20}\bselect\b|'\s*or\s*'?1'?\s*=\s*'?1|\bsleep\s*\(\s*\d|\bbenchmark\s*\(|information_schema|pg_sleep|;\s*drop\s+table|xp_cmdshell)/i],
  ['path_traversal', /(\.\.\/|\.\.\\|%2e%2e|%252e)/i],
  ['xss', /(<script|javascript:|onerror\s*=|onload\s*=|<svg[^>]*on)/i],
  ['command_injection', /(;|\||`|\$\()\s*(cat|curl|wget|bash|sh|nc|id|whoami)\b/i],
  ['nosql_injection', /(\[\$(ne|gt|where|regex)\]|\$where)/i],
];

export function classifyRequest(rawUrl: string): { probe: boolean; attack: string | null } {
  let url = rawUrl;
  try { url = decodeURIComponent(rawUrl); } catch { /* URL malformada: avalia como veio */ }
  return { probe: PROBE.test(url.split('?')[0]), attack: ATTACK.find(([, re]) => re.test(url))?.[0] ?? null };
}

@Injectable()
export class SecurityMonitorService {
  private readonly log = new Logger('Security');
  private readonly buckets = new Map<string, Bucket>();
  private alertsThisHour: number[] = [];

  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly mail: MailService) {}

  private bucket(ip: string) {
    const now = Date.now();
    let b = this.buckets.get(ip);
    if (!b || now - b.start > WINDOW_MS) {
      b = { start: now, denied: 0, suspicious: 0, recorded: new Set(), alertedAt: b?.alertedAt, blockedUntil: b?.blockedUntil };
      this.buckets.set(ip, b);
    }
    if (this.buckets.size > 20_000) { // memória limitada: descarta os mais antigos
      for (const [k, v] of this.buckets) { if (now - v.start > WINDOW_MS && !(v.blockedUntil && v.blockedUntil > now)) this.buckets.delete(k); }
    }
    return b;
  }

  isBlocked(ip: string) {
    const b = this.buckets.get(ip);
    return !!b?.blockedUntil && b.blockedUntil > Date.now();
  }

  /** Evento de segurança: linha JSON sempre; auditoria só para medium/high (uma vez por tipo e IP na janela). */
  private event(severity: 'low' | 'medium' | 'high', event: string, req: Request & { ctx?: any; requestId?: string }, status: number, b: Bucket, extra: Record<string, unknown> = {}) {
    const ip = req.ip ?? 'desconhecido';
    const line = {
      type: 'security', severity, event, ip, method: req.method, path: (req.originalUrl ?? req.url).split('?')[0].slice(0, 200), status,
      tenantId: req.ctx?.tenantId || null, userId: req.ctx?.userId || null, apiKeyId: req.ctx?.apiKeyId || null, requestId: req.requestId, ...extra,
    };
    if (severity === 'low') this.log.log(JSON.stringify(line)); else this.log.warn(JSON.stringify(line));
    if (severity !== 'low' && !b.recorded.has(event)) {
      b.recorded.add(event);
      void this.audit.log({ tenantId: line.tenantId ?? '', userId: line.userId, ip }, `security.${event}`, 'request', req.requestId ?? null, { severity, method: line.method, path: line.path, status, ...extra }).catch(() => undefined);
    }
  }

  private async alert(ip: string, b: Bucket, reason: string) {
    const now = Date.now();
    if (b.alertedAt && now - b.alertedAt < ALERT_EVERY_MS) return;
    this.alertsThisHour = this.alertsThisHour.filter((t) => now - t < 3600_000);
    if (this.alertsThisHour.length >= MAX_ALERTS_PER_HOUR) return;
    b.alertedAt = now;
    this.alertsThisHour.push(now);
    const admins = await this.prisma.user.findMany({ where: { isPlatformAdmin: true, active: true }, select: { email: true } }).catch(() => []);
    const body = [
      `Atividade suspeita detectada no DistribuiFlow.`, '',
      `Motivo: ${reason}`, `Origem (IP): ${ip}`,
      `Nos últimos 5 minutos: ${b.denied} acessos negados, ${b.suspicious} tentativas suspeitas.`,
      b.blockedUntil && b.blockedUntil > now ? `Ação automática: IP bloqueado temporariamente até ${new Date(b.blockedUntil).toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo' })} (15 min).` : 'Ação automática: nenhuma (só registro).',
      '', 'Detalhes: auditoria (ações security.*) e logs da API (type=security).',
    ].join('\n');
    for (const a of admins) await this.mail.send(a.email, 'DistribuiFlow — alerta de segurança', body).catch(() => undefined);
  }

  /** Middleware Express: identificador de correlação, bloqueio temporário e observação do resultado. */
  middleware() {
    return (req: Request & { requestId?: string; ctx?: any }, res: Response, next: NextFunction) => {
      const incoming = String(req.headers['x-request-id'] ?? '');
      req.requestId = /^[A-Za-z0-9_-]{8,64}$/.test(incoming) ? incoming : randomBytes(9).toString('base64url');
      res.setHeader('X-Request-Id', req.requestId);
      const ip = req.ip ?? 'desconhecido';
      if (this.isBlocked(ip)) {
        res.status(429).json({ statusCode: 429, code: 'TEMPORARILY_BLOCKED', message: 'Muitas requisições suspeitas. Tente novamente mais tarde.', requestId: req.requestId });
        return;
      }
      const { probe, attack } = classifyRequest(req.originalUrl ?? req.url);
      res.on('finish', () => {
        try { this.observe(req, res.statusCode, probe, attack); } catch { /* o monitor nunca derruba a requisição */ }
      });
      next();
    };
  }

  private observe(req: Request & { requestId?: string; ctx?: any }, status: number, probe: boolean, attack: string | null) {
    const ip = req.ip ?? 'desconhecido';
    const b = this.bucket(ip);
    if (probe || attack) {
      b.suspicious++;
      this.event('medium', attack ?? 'probe', req, status, b);
    }
    if (status === 401 || status === 403) {
      b.denied++;
      this.event('low', status === 401 ? 'unauthenticated' : 'forbidden', req, status, b);
    }
    if (b.suspicious >= SUSPICIOUS_BLOCK && !(b.blockedUntil && b.blockedUntil > Date.now())) {
      b.blockedUntil = Date.now() + BLOCK_MS;
      this.event('high', 'temporary_block', req, status, b, { suspicious: b.suspicious, minutes: BLOCK_MS / 60_000 });
      void this.alert(ip, b, 'varredura em massa (muitas tentativas suspeitas)');
    } else if (b.suspicious >= SUSPICIOUS_ALERT) {
      this.event('high', 'attack_burst', req, status, b, { suspicious: b.suspicious });
      void this.alert(ip, b, 'várias tentativas de ataque em poucos minutos');
    } else if (b.denied >= DENIED_ALERT) {
      this.event('high', 'access_denied_burst', req, status, b, { denied: b.denied });
      void this.alert(ip, b, 'muitos acessos negados em poucos minutos (possível tentativa de acesso indevido ou adivinhação de senhas)');
    }
  }
}
