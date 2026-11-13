'use client';
import { useQuery } from '@tanstack/react-query';
import { BellRing, Mail, MessageCircle, Send } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { date } from '@/lib/format';
import { useAction } from '@/lib/hooks';
import { Badge, Button, Card, ErrorBox, Field, Input, Select } from './ui';

const STEP_LABEL = (d: number) => (d < 0 ? `${-d} dia${d === -1 ? '' : 's'} antes` : d === 0 ? 'No dia do vencimento' : `${d} dia${d === 1 ? '' : 's'} depois`);
const STATUS: Record<string, { label: string; tone: 'green' | 'red' | 'gray' }> = { SENT: { label: 'Enviado', tone: 'green' }, FAILED: { label: 'Falhou', tone: 'red' }, SKIPPED: { label: 'Sem contato', tone: 'gray' } };

/** Configurações › Automações › Régua de cobrança. */
export function CollectionCard() {
  const { data, refetch } = useQuery({ queryKey: ['collection'], queryFn: () => api('/collection') });
  const notices = useQuery({ queryKey: ['collection-notices'], queryFn: () => api('/collection/notices') });
  const preview = useQuery({ queryKey: ['collection-preview'], queryFn: () => api('/collection/preview') });
  const [form, setForm] = useState<any>(null);
  useEffect(() => { if (data && !form) setForm({ enabled: data.enabled, hour: data.hour, steps: data.steps, whatsapp: data.whatsapp, email: data.email, attachCharge: data.attachCharge, blockOverdueDays: data.blockOverdueDays, whatsappTemplate: data.whatsappTemplate ?? '', templateLang: data.templateLang ?? 'pt_BR' }); }, [data]); // eslint-disable-line
  const save = useAction(() => api('/collection', { method: 'PUT', body: { ...form, whatsappTemplate: form.whatsappTemplate || null, blockOverdueDays: form.blockOverdueDays ? Number(form.blockOverdueDays) : null } }), {
    success: 'Régua de cobrança salva', onSuccess: () => { refetch(); notices.refetch(); },
  });
  if (!data || !form) return null;
  const set = (patch: any) => setForm({ ...form, ...patch });
  const toggleStep = (d: number) => set({ steps: form.steps.includes(d) ? form.steps.filter((x: number) => x !== d) : [...form.steps, d].sort((a: number, b: number) => a - b) });
  return (
    <div className="space-y-4">
      <Card title={<span className="flex items-center gap-2"><BellRing className="h-4 w-4" /> Régua de cobrança</span>}
        actions={!data.available ? <Badge tone="yellow">Planos Pro e Business</Badge> : data.enabled ? <Badge tone="green">Ligada</Badge> : <Badge>Desligada</Badge>}>
        <p className="mb-4 text-sm text-muted">
          O sistema avisa seus clientes antes e depois do vencimento de cada conta a receber, com o link para pagar por Pix ou boleto. Quando o cliente paga, a baixa é automática (Asaas). Você não precisa cobrar ninguém à mão.
        </p>
        <div className="space-y-4 text-sm">
          <label className="flex items-center gap-2 font-medium"><input type="checkbox" checked={form.enabled} disabled={!data.available} onChange={(e) => set({ enabled: e.target.checked })} /> Ligar a régua de cobrança</label>

          <div>
            <p className="mb-1 font-medium">Quando avisar</p>
            <div className="flex flex-wrap gap-2">
              {data.allowedSteps.map((d: number) => (
                <button key={d} type="button" onClick={() => toggleStep(d)} className={`rounded-full border px-3 py-1 text-xs ${form.steps.includes(d) ? 'border-brand bg-brand text-white' : 'border-base hover:bg-surface-2'}`}>{STEP_LABEL(d)}</button>
              ))}
            </div>
            <p className="mt-1 text-xs text-muted">Cada aviso é enviado uma única vez por conta. Os envios do dia saem a partir do horário abaixo.</p>
          </div>

          <div className="grid gap-3 md:grid-cols-3">
            <Field label="Enviar a partir de"><Select value={form.hour} onChange={(e) => set({ hour: Number(e.target.value) })}>{Array.from({ length: 15 }, (_, i) => i + 6).map((h) => <option key={h} value={h}>{String(h).padStart(2, '0')}:00</option>)}</Select></Field>
            <Field label="Bloquear venda a prazo para quem atrasar mais de" hint="Quem tem permissão de liberar crédito pode autorizar">
              <Select value={form.blockOverdueDays ?? ''} onChange={(e) => set({ blockOverdueDays: e.target.value ? Number(e.target.value) : null })}>
                <option value="">Não bloquear</option>
                {[3, 5, 7, 10, 15, 30, 60].map((d) => <option key={d} value={d}>{d} dias</option>)}
              </Select>
            </Field>
          </div>

          <div>
            <p className="mb-1 font-medium">Por onde</p>
            <label className="flex items-center gap-2"><input type="checkbox" checked={form.email} onChange={(e) => set({ email: e.target.checked })} /> <Mail className="h-4 w-4" /> E-mail do cliente (respostas vão para o e-mail da sua empresa)</label>
            <label className="mt-1 flex items-center gap-2"><input type="checkbox" checked={form.whatsapp} onChange={(e) => set({ whatsapp: e.target.checked })} /> <MessageCircle className="h-4 w-4 text-green-600" /> WhatsApp oficial {!data.whatsappConnected && <span className="text-xs text-warning">(conecte em Integrações › WhatsApp oficial)</span>}</label>
            {form.whatsapp && (
              <div className="mt-2 rounded-lg border border-base p-3">
                <p className="mb-2 text-xs text-muted">
                  Pela regra do WhatsApp, cliente que não conversou com você nas últimas 24 h só recebe <b>modelo aprovado</b>. Crie na Meta um modelo da categoria <b>Utilidade</b> com 5 variáveis, por exemplo:<br />
                  <i>“Olá, {'{{1}}'}! Lembrete: {'{{2}}'} no valor de {'{{3}}'}, vencimento {'{{4}}'}. Pague por Pix ou boleto: {'{{5}}'}”</i><br />
                  ({'{{1}}'} nome, {'{{2}}'} descrição, {'{{3}}'} valor, {'{{4}}'} vencimento, {'{{5}}'} link de pagamento).
                </p>
                <div className="flex flex-wrap gap-2">
                  <Field label="Nome do modelo aprovado"><Input className="w-60" value={form.whatsappTemplate} onChange={(e) => set({ whatsappTemplate: e.target.value })} placeholder="cobranca_vencimento" /></Field>
                  <Field label="Idioma"><Input className="w-24" value={form.templateLang} onChange={(e) => set({ templateLang: e.target.value })} /></Field>
                </div>
              </div>
            )}
          </div>

          <label className="flex items-center gap-2"><input type="checkbox" checked={form.attachCharge} onChange={(e) => set({ attachCharge: e.target.checked })} /> Mandar link de pagamento (Pix e boleto pelo Asaas){!data.asaasConnected && <span className="text-xs text-warning">(conecte o Asaas em Integrações)</span>}</label>
          {form.attachCharge && <p className="-mt-3 pl-6 text-xs text-muted">Para gerar boleto, o cliente precisa ter CPF ou CNPJ cadastrado. Sem isso, o aviso vai sem o link.</p>}

          <div className="flex items-center gap-3">
            <Button loading={save.isPending} onClick={() => save.mutate(undefined)}>Salvar régua</Button>
            {data.lastRunOn && <span className="text-xs text-muted">Última rodada: {date(data.lastRunOn)}</span>}
          </div>
          <ErrorBox error={save.error} />
        </div>
      </Card>

      {preview.data && (
        <Card title="Como o cliente recebe">
          <div className="grid gap-3 md:grid-cols-2">
            {[['Antes do vencimento', preview.data.before], ['Depois do vencimento', preview.data.after]].map(([t, m]) => (
              <div key={t}>
                <p className="mb-1 text-xs font-medium text-muted">{t}</p>
                <div className="whitespace-pre-wrap rounded-lg bg-green-100 p-3 text-sm text-green-950 dark:bg-green-900/40 dark:text-green-50">{m}</div>
              </div>
            ))}
          </div>
        </Card>
      )}

      <Card title="Avisos enviados">
        {!notices.data?.length ? <p className="text-sm text-muted">Nenhum aviso enviado ainda.</p> : (
          <div className="max-h-96 overflow-y-auto">
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs text-muted"><th className="py-1">Quando</th><th>Cliente</th><th>Conta</th><th>Aviso</th><th>Canal</th><th>Situação</th></tr></thead>
              <tbody>
                {notices.data.map((n: any) => (
                  <tr key={n.id} className="border-t border-base align-top">
                    <td className="py-1.5 text-xs">{date(n.createdAt, true)}</td>
                    <td>{n.receivable?.customer ?? '—'}</td>
                    <td className="text-xs">{n.receivable?.description}{n.receivable?.dueDate && <span className="text-muted"> · venc. {date(n.receivable.dueDate)}</span>}</td>
                    <td className="text-xs">{n.step === null ? 'Manual' : STEP_LABEL(n.step)}</td>
                    <td className="text-xs">{n.channel === 'whatsapp' ? 'WhatsApp' : 'E-mail'}</td>
                    <td><Badge tone={STATUS[n.status]?.tone ?? 'gray'}>{STATUS[n.status]?.label ?? n.status}</Badge>{n.error && <p className="text-[10px] text-muted">{n.error}</p>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

/** Financeiro › conta a receber: envia o aviso de cobrança na hora. */
export function SendCollectionButton({ receivableId, onSent }: { receivableId: string; onSent?: () => void }) {
  const send = useAction(() => api(`/collection/receivables/${receivableId}/send`, { body: {} }), {
    onSuccess: (r: any) => onSent?.(),
  });
  const res = send.data as any;
  return (
    <div className="mb-4 rounded-lg border border-base p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium">Cobrar o cliente agora</span>
        <Button size="sm" variant="secondary" loading={send.isPending} onClick={() => send.mutate(undefined)}><Send className="h-4 w-4" /> Enviar cobrança</Button>
      </div>
      <p className="mt-1 text-xs text-muted">Usa os canais e o link de pagamento configurados na régua de cobrança (Configurações › Automações).</p>
      {res?.results?.map((x: any) => (
        <p key={x.channel} className="mt-1 text-xs">{x.channel === 'whatsapp' ? 'WhatsApp' : 'E-mail'}: <Badge tone={STATUS[x.status]?.tone ?? 'gray'}>{STATUS[x.status]?.label ?? x.status}</Badge> {x.destination && <span className="text-muted">{x.destination}</span>} {x.error && <span className="text-danger">{x.error}</span>}</p>
      ))}
      <ErrorBox error={send.error} />
    </div>
  );
}
