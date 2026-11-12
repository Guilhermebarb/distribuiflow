import { Injectable, Logger } from '@nestjs/common';
import nodemailer, { Transporter } from 'nodemailer';

export interface OutboxMessage {
  to: string;
  subject: string;
  body: string;
  meta?: Record<string, string>;
}

/**
 * Envio de e-mail transacional.
 *  - MAIL_PROVIDER=log  → apenas registra (desenvolvimento/testes). O conteúdo só aparece no log em development.
 *  - MAIL_PROVIDER=smtp → envia via SMTP (SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD, SMTP_SECURE, MAIL_FROM).
 *    Funciona com qualquer provedor SMTP (Resend, SendGrid, Amazon SES, Mailgun, Google Workspace, Locaweb…).
 * Falha no envio é registrada sem expor o conteúdo e não revela ao solicitante se o e-mail existe.
 */
@Injectable()
export class MailService {
  private readonly log = new Logger('Mail');
  private transporter: Transporter | null = null;
  /** Caixa de saída em memória — usada nos testes automatizados (provider=log). */
  readonly outbox: OutboxMessage[] = [];

  private provider() {
    return process.env.MAIL_PROVIDER ?? 'log';
  }

  private smtp() {
    if (this.transporter) return this.transporter;
    const host = process.env.SMTP_HOST;
    if (!host) throw new Error('MAIL_PROVIDER=smtp requer SMTP_HOST');
    this.transporter = nodemailer.createTransport({
      host,
      port: Number(process.env.SMTP_PORT ?? 587),
      secure: process.env.SMTP_SECURE === 'true',
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD } : undefined,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
    });
    return this.transporter;
  }

  async send(to: string, subject: string, body: string, meta?: Record<string, string>) {
    const provider = this.provider();
    if (provider === 'log') {
      this.outbox.push({ to, subject, body, meta });
      if (this.outbox.length > 100) this.outbox.shift();
      if (process.env.NODE_ENV === 'development') this.log.log(`[DEV] E-mail para ${to}: ${subject}\n${body}`);
      else this.log.log(`E-mail "${subject}" registrado (provider=log, nenhum envio real)`);
      return;
    }
    if (provider !== 'smtp') throw new Error(`Provedor de e-mail "${provider}" não suportado (use log ou smtp)`);
    try {
      await this.smtp().sendMail({ from: process.env.MAIL_FROM ?? 'nao-responda@distribuiflow.local', to, subject, text: body });
      this.log.log(`E-mail "${subject}" enviado`);
    } catch (e: any) {
      // Sem destinatário/conteúdo no log (dados pessoais e links de redefinição).
      this.log.error(`Falha ao enviar e-mail "${subject}": ${e?.code ?? e?.message ?? 'erro desconhecido'}`);
    }
  }

  /** Verifica conexão e autenticação SMTP (usado no healthcheck de configuração). */
  async verify() {
    if (this.provider() !== 'smtp') return { provider: this.provider(), ok: true };
    await this.smtp().verify();
    return { provider: 'smtp', ok: true };
  }
}
