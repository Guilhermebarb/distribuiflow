import { Injectable, Logger, Optional } from '@nestjs/common';
import nodemailer, { Transporter } from 'nodemailer';
import { PrismaService } from '../../prisma/prisma.service';
import { decryptSecret } from './totp';
import { renderEmailHtml } from '../../common/email-template';

export interface OutboxMessage {
  to: string;
  subject: string;
  body: string;
  /** Versão HTML com a marca (gerada a partir do texto). */
  html?: string;
  meta?: Record<string, string>;
}

/** Configuração SMTP salva pelo administrador da plataforma (senha cifrada com MFA_ENCRYPTION_KEY). */
export interface EmailSettings {
  enabled: boolean;
  host: string;
  port: number;
  secure: boolean;
  user: string;
  passwordEnc?: string | null;
  fromAddress: string;
  fromName: string;
  replyTo?: string | null;
}

export const EMAIL_SETTINGS_KEY = 'email';

type Resolved =
  | { provider: 'log' }
  | { provider: 'smtp'; host: string; port: number; secure: boolean; user?: string; pass?: string; from: string; replyTo?: string; source: 'db' | 'env' };

/**
 * Envio de e-mail transacional. Ordem de configuração:
 *  1. Painel da plataforma › E-mail do sistema (banco, senha cifrada) — quando ativado;
 *  2. Variáveis de ambiente (MAIL_PROVIDER=smtp, SMTP_*, MAIL_FROM);
 *  3. MAIL_PROVIDER=log (padrão): apenas registra, sem envio real.
 * Falha no envio é registrada sem expor conteúdo e não revela ao solicitante se o e-mail existe.
 */
@Injectable()
export class MailService {
  private readonly log = new Logger('Mail');
  private transporter: Transporter | null = null;
  private transporterKey = '';
  private cache: { at: number; value: Resolved } | null = null;
  /** Caixa de saída em memória — usada nos testes automatizados (provider=log). */
  readonly outbox: OutboxMessage[] = [];

  constructor(@Optional() private readonly prisma?: PrismaService) {}

  /** Chamado ao salvar a configuração no painel. */
  invalidate() {
    this.cache = null;
  }

  private async resolve(): Promise<Resolved> {
    if (this.cache && Date.now() - this.cache.at < 60_000) return this.cache.value;
    let value: Resolved | null = null;
    if (this.prisma) {
      const row = await this.prisma.platformSetting.findUnique({ where: { key: EMAIL_SETTINGS_KEY } }).catch(() => null);
      const s = row?.value as unknown as EmailSettings | undefined;
      if (s?.enabled) {
        value = {
          provider: 'smtp', host: s.host, port: s.port, secure: s.secure, user: s.user,
          pass: s.passwordEnc ? decryptSecret(s.passwordEnc) : undefined,
          from: s.fromName ? `"${s.fromName.replace(/"/g, '')}" <${s.fromAddress}>` : s.fromAddress,
          replyTo: s.replyTo || undefined, source: 'db',
        };
      }
    }
    if (!value) {
      const provider = process.env.MAIL_PROVIDER ?? 'log';
      if (provider === 'log') value = { provider: 'log' };
      else if (provider === 'smtp') {
        if (!process.env.SMTP_HOST) throw new Error('MAIL_PROVIDER=smtp requer SMTP_HOST');
        value = {
          provider: 'smtp', host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT ?? 587), secure: process.env.SMTP_SECURE === 'true',
          user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD, from: process.env.MAIL_FROM ?? 'nao-responda@distribuiflow.local', source: 'env',
        };
      } else throw new Error(`Provedor de e-mail "${provider}" não suportado (use log ou smtp)`);
    }
    this.cache = { at: Date.now(), value };
    return value;
  }

  private smtp(c: Extract<Resolved, { provider: 'smtp' }>) {
    const key = [c.host, c.port, c.secure, c.user, c.pass].join('|');
    if (this.transporter && this.transporterKey === key) return this.transporter;
    this.transporter = nodemailer.createTransport({
      host: c.host, port: c.port, secure: c.secure,
      auth: c.user ? { user: c.user, pass: c.pass } : undefined,
      connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000,
    });
    this.transporterKey = key;
    return this.transporter;
  }

  /** true quando há envio real (SMTP); false no modo log (nada sai do servidor). */
  async isLive() {
    return (await this.resolve()).provider === 'smtp';
  }

  /** Envia lançando erro em caso de falha (usado pelo teste do painel). */
  async sendOrThrow(to: string, subject: string, body: string, meta?: Record<string, string>, opts: { replyTo?: string | null } = {}) {
    const c = await this.resolve();
    if (c.provider === 'log') {
      this.outbox.push({ to, subject, body, html: renderEmailHtml(subject, body), meta });
      if (this.outbox.length > 100) this.outbox.shift();
      if (process.env.NODE_ENV === 'development') this.log.log(`[DEV] E-mail para ${to}: ${subject}\n${body}`);
      else this.log.log(`E-mail "${subject}" registrado (provider=log, nenhum envio real)`);
      return { provider: 'log' as const };
    }
    // Texto puro + HTML com a marca: cada leitor de e-mail mostra a melhor versão que suporta.
    await this.smtp(c).sendMail({ from: c.from, to, subject, text: body, html: renderEmailHtml(subject, body), replyTo: opts.replyTo || c.replyTo });
    this.log.log(`E-mail "${subject}" enviado (${c.source})`);
    return { provider: 'smtp' as const, source: c.source };
  }

  async send(to: string, subject: string, body: string, meta?: Record<string, string>) {
    try {
      await this.sendOrThrow(to, subject, body, meta);
    } catch (e: any) {
      if (/não suportado|requer SMTP_HOST/.test(String(e?.message))) throw e;
      // Sem destinatário/conteúdo no log (dados pessoais e links de redefinição).
      this.log.error(`Falha ao enviar e-mail "${subject}": ${e?.code ?? e?.responseCode ?? e?.message ?? 'erro desconhecido'}`);
    }
  }
}
