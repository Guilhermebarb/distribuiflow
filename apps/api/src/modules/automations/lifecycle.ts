import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { MailService } from '../auth/mail.service';
import { OnboardingService } from './automations';

export type LifecycleKey = 'welcome' | 'nudge' | 'trial_end' | 'idle';
const DAY = 86_400_000;

/**
 * Mensagens automáticas para o proprietário durante o começo de uso (ajudam a não perder o cliente):
 * - welcome:   logo após o cadastro (até 2 dias depois);
 * - nudge:     a partir do 3º dia, se os passos obrigatórios dos "Primeiros passos" não estiverem completos;
 * - trial_end: faltando 3 dias ou menos para o fim do teste grátis, sem assinatura paga;
 * - idle:      depois de 7 dias sem ninguém entrar (só para quem já tinha entrado).
 * Cada mensagem sai no máximo uma vez por empresa (marcada em tenants.lifecycleSent).
 * Rotina de hora em hora; desligável por LIFECYCLE_SCHEDULER=off. Sem SMTP real (modo log) a rotina não roda,
 * para as mensagens não serem "gastas" antes de o e-mail estar ligado.
 */
@Injectable()
export class LifecycleService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Mensagens do teste');
  private timer?: NodeJS.Timeout;
  constructor(private readonly prisma: PrismaService, private readonly mail: MailService, private readonly onboarding: OnboardingService) {}

  onModuleInit() {
    if (process.env.NODE_ENV === 'test' || process.env.LIFECYCLE_SCHEDULER === 'off') return;
    this.timer = setInterval(() => this.runScheduled().catch((e) => this.log.error(`Rotina falhou: ${e?.message}`)), 60 * 60_000);
  }
  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private async runScheduled() {
    if (!(await this.mail.isLive())) return;
    // Sem trava de sessão: a reserva atômica em "lifecycleSent" já impede envio em dobro, mesmo com rodadas simultâneas.
    await this.run(new Date(), { requireLive: true });
  }

  /** Executa uma rodada (exposto para testes; `tenantIds` limita a algumas empresas). Devolve o que foi enviado. */
  async run(now = new Date(), opts: { tenantIds?: string[]; requireLive?: boolean } = {}) {
    const sent: { tenantId: string; key: LifecycleKey }[] = [];
    const tenants = await this.prisma.tenant.findMany({
      where: { status: 'ACTIVE', isDemo: false, ...(opts.tenantIds ? { id: { in: opts.tenantIds } } : {}) },
      select: { id: true, name: true, createdAt: true, lifecycleSent: true, company: { select: { tradeName: true, legalName: true } }, subscription: { select: { status: true, currentPeriodEnd: true, billingExempt: true } } },
    });
    for (const t of tenants) {
      try {
        const key = await this.pick(t, now);
        if (!key) continue;
        const owner = await this.prisma.membership.findFirst({ where: { tenantId: t.id, active: true, role: { key: 'owner' }, user: { active: true } }, orderBy: { createdAt: 'asc' }, select: { user: { select: { email: true, name: true } } } });
        if (!owner) continue;
        const msg = await this.message(key, t, owner.user.name, now);
        // Reserva atômica: só quem marcar a chave primeiro envia (nada sai em dobro se duas rodadas se cruzarem).
        // Escolha consciente: se o processo cair entre a reserva e o aceite do servidor de e-mail, essa mensagem
        // não é reenviada (melhor perder um lembrete do que mandar o mesmo e-mail duas vezes).
        const claimed = await this.prisma.$executeRaw`UPDATE "tenants" SET "lifecycleSent" = array_append("lifecycleSent", ${key}) WHERE "id" = ${t.id} AND NOT (${key} = ANY("lifecycleSent"))`;
        if (claimed !== 1) continue;
        try {
          const r = await this.mail.sendOrThrow(owner.user.email, msg.subject, msg.body, { lifecycle: key });
          // O e-mail real foi desligado no meio da rodada: nada saiu, então a reserva é liberada.
          if (opts.requireLive && r.provider !== 'smtp') throw new Error('envio de e-mail desligado durante a rodada');
        } catch (e) {
          // Falha antes de o servidor de e-mail aceitar: libera a reserva para tentar na próxima rodada.
          await this.prisma.$executeRaw`UPDATE "tenants" SET "lifecycleSent" = array_remove("lifecycleSent", ${key}) WHERE "id" = ${t.id}`;
          throw e;
        }
        sent.push({ tenantId: t.id, key });
      } catch (e: any) {
        this.log.error(`Falha na empresa ${t.id}: ${e?.message ?? e}`);
      }
    }
    return sent;
  }

  /** Escolhe no máximo UMA mensagem por rodada, na ordem de prioridade. */
  private async pick(t: { id: string; createdAt: Date; lifecycleSent: string[]; subscription: { status: string; currentPeriodEnd: Date; billingExempt: boolean } | null }, now: Date): Promise<LifecycleKey | null> {
    const done = new Set(t.lifecycleSent);
    const age = (now.getTime() - t.createdAt.getTime()) / DAY;
    if (!done.has('welcome') && age < 2) return 'welcome';
    const sub = t.subscription;
    if (!done.has('trial_end') && sub?.status === 'TRIALING' && !sub.billingExempt) {
      const left = (sub.currentPeriodEnd.getTime() - now.getTime()) / DAY;
      if (left > 0 && left <= 3) return 'trial_end';
    }
    if (!done.has('nudge') && age >= 3 && age < 30) {
      const ob = await this.onboarding.status(t.id);
      if (!ob.allRequiredDone) return 'nudge';
    }
    if (!done.has('idle') && age >= 7) {
      const last = await this.prisma.userSession.aggregate({ where: { activeTenantId: t.id }, _max: { lastSeenAt: true } });
      const seen = last._max.lastSeenAt;
      if (seen && now.getTime() - seen.getTime() >= 7 * DAY) return 'idle';
    }
    return null;
  }

  private async message(key: LifecycleKey, t: { id: string; name: string; company: { tradeName: string | null; legalName: string } | null; subscription: { currentPeriodEnd: Date } | null }, ownerName: string, now: Date) {
    const app = process.env.APP_PUBLIC_URL ?? 'http://localhost:3000';
    const first = ownerName.split(' ')[0] || ownerName;
    const company = t.company?.tradeName || t.company?.legalName || t.name;
    const help = `Qualquer dúvida, é só responder este e-mail ou ver a central de ajuda: ${app}/ajuda`;
    switch (key) {
      case 'welcome':
        return {
          subject: `Bem-vindo ao DistribuiFlow, ${first}!`,
          body: `Olá, ${first}!\n\nA ${company} já está pronta no DistribuiFlow. Para começar a vender, siga os "Primeiros passos" do painel:\n\n1. Complete os dados da empresa\n2. Cadastre seus produtos (dá para importar a planilha do Excel)\n3. Dê entrada no estoque\n4. Faça a primeira venda ou lance o primeiro pedido\n\nAcesse: ${app}/dashboard\n\n${help}`,
        };
      case 'nudge': {
        const ob = await this.onboarding.status(t.id);
        const missing = ob.steps.filter((s) => !s.optional && !s.done);
        return {
          subject: `${first}, falta pouco para a ${company} começar a usar`,
          body: `Olá, ${first}!\n\nVimos que ainda faltam ${missing.length} passo${missing.length > 1 ? 's' : ''} para deixar tudo pronto:\n\n${missing.map((s) => `• ${s.title}: ${s.hint}\n  ${app}${s.href}`).join('\n')}\n\nSe preferir, a gente ajuda a cadastrar junto com você. ${help}`,
        };
      }
      case 'trial_end': {
        const left = Math.max(1, Math.ceil(((t.subscription?.currentPeriodEnd.getTime() ?? now.getTime()) - now.getTime()) / DAY));
        return {
          subject: `Seu teste grátis termina em ${left} dia${left > 1 ? 's' : ''}`,
          body: `Olá, ${first}!\n\nO teste grátis da ${company} no DistribuiFlow termina em ${left} dia${left > 1 ? 's' : ''}. Para continuar usando sem interrupção, escolha um plano:\n\n${app}/configuracoes?tab=assinatura\n\nSeus dados continuam guardados. ${help}`,
        };
      }
      case 'idle':
        return {
          subject: `${first}, sentimos sua falta no DistribuiFlow`,
          body: `Olá, ${first}!\n\nFaz uma semana que ninguém da ${company} entra no DistribuiFlow. Ficou alguma dúvida ou faltou alguma coisa? Responda este e-mail contando o que precisa: queremos ajudar.\n\nAcesse: ${app}/dashboard\n\n${help}`,
        };
    }
  }
}
