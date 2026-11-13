'use client';
import { useQuery } from '@tanstack/react-query';
import { Download, FileArchive, Send } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, download } from '@/lib/api';
import { date } from '@/lib/format';
import { useAction } from '@/lib/hooks';
import { usePerm } from './providers';
import { Button, ErrorBox, Field, Input, Modal, Select, useToast } from './ui';

function lastMonth() {
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() - 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}
function months(n = 12) {
  const out: string[] = [];
  const d = new Date();
  d.setDate(1);
  for (let i = 0; i < n; i++) { out.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`); d.setMonth(d.getMonth() - 1); }
  return out;
}
const label = (m: string) => m.split('-').reverse().join('/');

/** Financeiro › Contador: .zip do mês (XMLs + planilha), envio por e-mail e envio automático. */
export function AccountantButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}><FileArchive className="h-4 w-4" /> Contador</Button>
      {open && <AccountantDialog onClose={() => setOpen(false)} />}
    </>
  );
}

function AccountantDialog({ onClose }: { onClose: () => void }) {
  const can = usePerm();
  const toast = useToast();
  const { data, refetch } = useQuery({ queryKey: ['accounting'], queryFn: () => api('/accounting/settings') });
  const [month, setMonth] = useState(lastMonth());
  const [email, setEmail] = useState('');
  const [autoDay, setAutoDay] = useState<string>('');
  const [downloading, setDownloading] = useState(false);
  useEffect(() => { if (data) { setEmail(data.email ?? ''); setAutoDay(data.autoDay ? String(data.autoDay) : ''); } }, [data]);
  const save = useAction(() => api('/accounting/settings', { method: 'PUT', body: { email: email || null, autoDay: autoDay ? Number(autoDay) : null } }), { success: 'Dados do contador salvos', onSuccess: () => refetch() });
  const send = useAction(() => api('/accounting/send', { body: { month, email: email || undefined } }), {
    onSuccess: (r: any) => { toast.success(`Enviado para ${r.sentTo}: ${r.issued} nota(s) emitida(s), ${r.received} recebida(s)${r.pending ? ` · ${r.pending} pendência(s) no LEIA-ME` : ''}`); refetch(); },
  });
  async function get() {
    setDownloading(true);
    try { await download('/accounting/export', { month }, `contador-${month}.zip`); } catch (e) { toast.error(e); } finally { setDownloading(false); }
  }
  return (
    <Modal open onClose={onClose} title="Arquivos para o contador" size="lg">
      <div className="space-y-4 text-sm">
        <p className="text-muted">Um arquivo .zip com os <b>XMLs das notas emitidas</b> (NF-e e NFC-e, inclusive canceladas) e <b>recebidas</b> (NF-e de fornecedores importadas), mais uma <b>planilha</b> com vendas por dia, formas de pagamento e a relação das notas.</p>
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Mês"><Select className="w-36" value={month} onChange={(e) => setMonth(e.target.value)}>{months().map((m) => <option key={m} value={m}>{label(m)}</option>)}</Select></Field>
          <Button variant="secondary" loading={downloading} onClick={get}><Download className="h-4 w-4" /> Baixar .zip</Button>
          <Button loading={send.isPending} disabled={!email} onClick={() => send.mutate(undefined)}><Send className="h-4 w-4" /> Enviar ao contador</Button>
        </div>
        <ErrorBox error={send.error} />
        <div className="rounded-lg border border-base p-3">
          <p className="mb-2 font-medium">Contador</p>
          <div className="flex flex-wrap items-end gap-2">
            <Field label="E-mail do contador"><Input className="w-64" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="contador@escritorio.com.br" /></Field>
            <Field label="Enviar sozinho todo mês, no dia">
              <Select className="w-40" value={autoDay} onChange={(e) => setAutoDay(e.target.value)} disabled={!can('settings.manage')}>
                <option value="">Não enviar sozinho</option>
                {[1, 2, 3, 5, 7, 10, 15].map((d) => <option key={d} value={d}>Dia {d}</option>)}
              </Select>
            </Field>
            {can('settings.manage') && <Button variant="secondary" loading={save.isPending} onClick={() => save.mutate(undefined)}>Salvar</Button>}
          </div>
          <p className="mt-1 text-xs text-muted">O contador recebe um e-mail com o link para baixar (válido por 30 dias). No envio automático vai sempre o mês anterior.</p>
          <ErrorBox error={save.error} />
        </div>
        {data?.history?.length > 0 && (
          <div>
            <p className="mb-1 font-medium">Envios</p>
            <ul className="space-y-1 text-xs">{data.history.map((h: any) => <li key={h.id}>{date(h.createdAt, true)} · {label(h.month)} → {h.sentTo} · {h.downloads ? `baixado ${h.downloads}x` : 'ainda não baixado'}{new Date(h.expiresAt) < new Date() && ' · link expirado'}</li>)}</ul>
          </div>
        )}
        <p className="text-xs text-muted">Notas de homologação (teste) não entram. NF-e de fornecedores entram quando o XML é importado em Compras.</p>
      </div>
    </Modal>
  );
}
