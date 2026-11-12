import { Injectable, Logger } from '@nestjs/common';

export interface OutboxMessage {
  to: string;
  subject: string;
  body: string;
  meta?: Record<string, string>;
}

/**
 * Adaptador de e-mail. MAIL_PROVIDER=log apenas registra o envio (sem o conteúdo em produção).
 * Para produção, implementar um provedor SMTP/transacional neste ponto (pendência documentada).
 */
@Injectable()
export class MailService {
  private readonly log = new Logger('Mail');
  /** Caixa de saída em memória — usada nos testes automatizados. */
  readonly outbox: OutboxMessage[] = [];

  async send(to: string, subject: string, body: string, meta?: Record<string, string>) {
    const provider = process.env.MAIL_PROVIDER ?? 'log';
    if (provider !== 'log') throw new Error(`Provedor de e-mail "${provider}" não implementado`);
    this.outbox.push({ to, subject, body, meta });
    if (this.outbox.length > 100) this.outbox.shift();
    if (process.env.NODE_ENV === 'development') this.log.log(`[DEV] E-mail para ${to}: ${subject}\n${body}`);
    else this.log.log(`E-mail "${subject}" registrado (provider=log)`);
  }
}
