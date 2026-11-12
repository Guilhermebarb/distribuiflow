'use client';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, FileUp, Link2, Plus, Undo2, XCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { brl, cn, date } from '@/lib/format';
import { useAction } from '@/lib/hooks';
import { usePerm } from './providers';
import { Badge, Button, Card, ConfirmDialog, DataTable, Empty, Field, Input, Modal, Select, Spinner, Stat, useToast } from './ui';

const KIND_LABELS: Record<string, string> = {
  SALE_RECEIPT: 'Recebimento de venda', RECEIVABLE_SETTLEMENT: 'Baixa de conta a receber', PAYABLE_SETTLEMENT: 'Pagamento de conta', TRANSFER_IN: 'Transferência recebida',
  TRANSFER_OUT: 'Transferência enviada', CASH_WITHDRAWAL: 'Sangria', CASH_SUPPLY: 'Suprimento', CASH_DIFFERENCE: 'Diferença de caixa', REFUND: 'Estorno/devolução', REVERSAL: 'Estorno', ADJUSTMENT: 'Ajuste',
};

/** Lê o arquivo respeitando a codificação: muitos bancos brasileiros geram OFX em Windows-1252. */
async function readOfx(file: File) {
  const buf = await file.arrayBuffer();
  const head = new TextDecoder('ascii').decode(buf.slice(0, 600));
  const latin = /CHARSET:\s*(1252|ISO-8859-1|8859)/i.test(head) || /ENCODING:\s*USASCII/i.test(head) || /encoding="(windows-1252|iso-8859-1)"/i.test(head);
  return new TextDecoder(latin ? 'windows-1252' : 'utf-8').decode(buf);
}

function MatchDialog({ line, onClose }: { line: any; onClose: () => void }) {
  const { data, isLoading } = useQuery({ queryKey: ['rec-sug', line.id], queryFn: () => api(`/finance/reconciliation/lines/${line.id}/suggestions`) });
  const match = useAction((bankMovementId: string) => api(`/finance/reconciliation/lines/${line.id}/match`, { body: { bankMovementId } }), { success: 'Lançamento conciliado', invalidate: ['rec-lines', 'rec-summary'], onSuccess: onClose });
  return (
    <Modal open onClose={onClose} title="Conciliar com movimento do sistema" size="lg">
      <div className="mb-3 rounded-lg bg-surface-2 p-3 text-sm">
        <p className="text-xs text-muted">Extrato do banco · {date(line.postedAt)}</p>
        <p className="font-medium">{line.description}</p>
        <p className={cn('text-lg font-semibold', Number(line.amount) < 0 ? 'text-danger' : 'text-success')}>{brl(line.amount)}</p>
      </div>
      {isLoading ? <Spinner /> : (
        <DataTable rows={data ?? []} empty={<Empty title="Nenhum movimento compatível" description="Se o lançamento não existe no sistema, use “Registrar” para criá-lo." />} columns={[
          { key: 'occurredAt', label: 'Data', render: (m: any) => <span>{date(m.occurredAt)} <span className="text-xs text-muted">({m.daysApart}d)</span></span> },
          { key: 'description', label: 'Movimento', render: (m: any) => <div><p>{m.description ?? '—'}</p><p className="text-xs text-muted">{KIND_LABELS[m.kind] ?? m.kind}</p></div> },
          { key: 'amount', label: 'Valor', align: 'right', render: (m: any) => <span className={cn(!m.sameAmount && 'text-warning')}>{brl(m.amount)}</span> },
          { key: 'a', label: '', align: 'right', render: (m: any) => m.sameAmount ? <Button size="sm" loading={match.isPending} onClick={() => match.mutate(m.id)}><Link2 className="h-4 w-4" /> Conciliar</Button> : <span className="text-xs text-muted">valor diferente</span> },
        ]} />
      )}
      <p className="mt-3 text-xs text-muted">Só é possível conciliar com movimento de mesmo valor. Diferenças (tarifas, juros) devem ser registradas como lançamento separado.</p>
    </Modal>
  );
}

function RegisterDialog({ line, onClose }: { line: any; onClose: () => void }) {
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api('/settings') });
  const out = Number(line.amount) < 0;
  const cats = (settings.data?.financialCategories ?? []).filter((c: any) => c.kind === (out ? 'EXPENSE' : 'REVENUE') && c.name !== 'Compra de mercadorias');
  const [categoryId, setCategoryId] = useState('');
  const [description, setDescription] = useState(line.description);
  useEffect(() => {
    if (!categoryId && cats.length) {
      const guess = out && /tarifa|taxa|iof|juros|encargo/i.test(line.description) ? cats.find((c: any) => /taxa|imposto/i.test(c.name)) : undefined;
      setCategoryId((guess ?? cats[0]).id);
    }
  }, [cats.length]); // eslint-disable-line
  const reg = useAction(() => api(`/finance/reconciliation/lines/${line.id}/register`, { body: { categoryId, description } }), { success: out ? 'Despesa registrada e conciliada' : 'Receita registrada e conciliada', invalidate: ['rec-lines', 'rec-summary', 'fin-summary', 'fin-accounts'], onSuccess: onClose });
  return (
    <Modal open onClose={onClose} title={out ? 'Registrar despesa do extrato' : 'Registrar receita do extrato'} footer={<Button loading={reg.isPending} disabled={!categoryId} onClick={() => reg.mutate(undefined)}>Registrar e conciliar</Button>}>
      <p className="mb-3 text-sm">{date(line.postedAt)} · <b className={out ? 'text-danger' : 'text-success'}>{brl(line.amount)}</b></p>
      <div className="space-y-3">
        <Field label="Descrição"><Input value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
        <Field label={out ? 'Categoria de despesa' : 'Categoria de receita'}><Select value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>{cats.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
      </div>
      <p className="mt-3 text-xs text-muted">Cria {out ? 'uma conta a pagar' : 'uma conta a receber'} já baixada na data do extrato: entra no saldo da conta e no resultado gerencial.</p>
    </Modal>
  );
}

export function Reconciliation() {
  const can = usePerm();
  const toast = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const accounts = useQuery({ queryKey: ['fin-summary'], queryFn: () => api('/finance/summary') });
  const banks = (accounts.data?.accounts ?? []).filter((a: any) => a.type !== 'CASH');
  const [accountId, setAccountId] = useState('');
  const [status, setStatus] = useState('UNMATCHED');
  const [matching, setMatching] = useState<any>(null);
  const [registering, setRegistering] = useState<any>(null);
  const [ignoring, setIgnoring] = useState<any>(null);
  const [importing, setImporting] = useState(false);
  useEffect(() => { if (!accountId && banks.length) setAccountId(banks[0].id); }, [banks.length]); // eslint-disable-line

  const summary = useQuery({ queryKey: ['rec-summary', accountId], queryFn: () => api('/finance/reconciliation/summary', { query: { accountId } }), enabled: !!accountId });
  const lines = useQuery({ queryKey: ['rec-lines', accountId, status], queryFn: () => api('/finance/reconciliation/lines', { query: { accountId, status: status || undefined } }), enabled: !!accountId });
  const ignore = useAction((reason: string) => api(`/finance/reconciliation/lines/${ignoring.id}/ignore`, { body: { reason } }), { success: 'Lançamento ignorado', invalidate: ['rec-lines', 'rec-summary'], onSuccess: () => setIgnoring(null) });
  const unmatch = useAction((id: string) => api(`/finance/reconciliation/lines/${id}/unmatch`, { body: {} }), { success: 'Conciliação desfeita', invalidate: ['rec-lines', 'rec-summary'] });

  async function onFile(file?: File) {
    if (!file || !accountId) return;
    setImporting(true);
    try {
      const content = await readOfx(file);
      const r = await api('/finance/reconciliation/import', { body: { accountId, fileName: file.name, content } });
      toast.success(`${r.linesImported} lançamento(s) importado(s), ${r.linesAutoMatched} conciliado(s) automaticamente${r.linesDuplicated ? `, ${r.linesDuplicated} já importado(s) antes` : ''}.`);
      summary.refetch();
      lines.refetch();
    } catch (e) {
      toast.error(e);
    } finally {
      setImporting(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  if (accounts.isLoading) return <Spinner />;
  if (!banks.length) return <Empty title="Nenhuma conta bancária" description="Cadastre uma conta do tipo Banco ou Liquidação em Contas e saldos." />;
  const s = summary.data;
  const bc = s?.balanceCheck;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-2">
        <Field label="Conta bancária"><Select value={accountId} onChange={(e) => setAccountId(e.target.value)}>{banks.map((a: any) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select></Field>
        {can('finance.manage') && <>
          <input ref={fileRef} type="file" accept=".ofx,.OFX,application/x-ofx" className="hidden" onChange={(e) => onFile(e.target.files?.[0])} />
          <Button loading={importing} onClick={() => fileRef.current?.click()}><FileUp className="h-4 w-4" /> Importar extrato OFX</Button>
        </>}
        <p className="basis-full text-xs text-muted">Exporte o extrato no internet banking em formato OFX (Money/Quicken). Importar não altera saldos: o extrato é comparado com os lançamentos do sistema. Arquivos repetidos são ignorados automaticamente.</p>
      </div>

      {s && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          <Stat label="Pendentes" value={s.unmatched} tone={s.unmatched ? 'warning' : 'success'} hint={s.firstPendingDate ? `desde ${date(s.firstPendingDate)}` : 'tudo conciliado'} />
          <Stat label="Conciliados" value={s.matched} />
          <Stat label="Ignorados" value={s.ignored} />
          <Stat label="No sistema e não no extrato" value={s.systemMovementsNotInStatement} hint="no período dos extratos" tone={s.systemMovementsNotInStatement ? 'warning' : undefined} />
          <Stat label="Saldo banco × sistema" value={bc ? brl(bc.difference) : '—'} tone={bc && Number(bc.difference) !== 0 ? 'danger' : bc ? 'success' : undefined}
            hint={bc ? `em ${date(bc.at)}: banco ${brl(bc.bankBalance)} · sistema ${brl(bc.systemBalance)}` : 'importe um extrato com saldo'} />
        </div>
      )}

      <Card>
        <div className="mb-3 flex gap-1">
          {[['UNMATCHED', 'Pendentes'], ['MATCHED', 'Conciliados'], ['IGNORED', 'Ignorados'], ['', 'Todos']].map(([k, l]) => (
            <Button key={k} size="sm" variant={status === k ? 'primary' : 'secondary'} onClick={() => setStatus(k)}>{l}</Button>
          ))}
        </div>
        {lines.isLoading ? <Spinner /> : (
          <DataTable rows={lines.data ?? []} empty={<Empty title={status === 'UNMATCHED' ? 'Nenhuma pendência' : 'Nenhum lançamento'} description={status === 'UNMATCHED' ? 'Importe um extrato OFX para começar a conciliação.' : undefined} />} columns={[
            { key: 'postedAt', label: 'Data', render: (l: any) => date(l.postedAt) },
            { key: 'description', label: 'Extrato do banco', render: (l: any) => <span className="text-sm">{l.description}</span> },
            { key: 'amount', label: 'Valor', align: 'right', render: (l: any) => <span className={Number(l.amount) < 0 ? 'text-danger' : 'text-success'}>{brl(l.amount)}</span> },
            { key: 'status', label: 'Situação', render: (l: any) => l.status === 'MATCHED'
              ? <span className="flex items-center gap-1 text-xs"><CheckCircle2 className="h-4 w-4 text-success" /> {({ AUTO: 'Automático', MANUAL: 'Manual', CREATED: 'Registrado' } as any)[l.matchMode]}<span className="text-muted">· {l.movement?.description ?? ''}</span></span>
              : l.status === 'IGNORED' ? <span className="flex items-center gap-1 text-xs"><XCircle className="h-4 w-4 text-muted" /> {l.ignoreReason}</span>
              : <Badge tone="yellow">Pendente</Badge> },
            { key: 'a', label: '', align: 'right', render: (l: any) => can('finance.manage') && (
              <div className="flex justify-end gap-1">
                {l.status === 'UNMATCHED' && <>
                  <Button size="sm" variant="secondary" onClick={() => setMatching(l)}><Link2 className="h-4 w-4" /> Conciliar</Button>
                  <Button size="sm" variant="ghost" onClick={() => setRegistering(l)}><Plus className="h-4 w-4" /> Registrar</Button>
                  <Button size="sm" variant="ghost" onClick={() => setIgnoring(l)}>Ignorar</Button>
                </>}
                {l.status !== 'UNMATCHED' && l.matchMode !== 'CREATED' && <Button size="sm" variant="ghost" onClick={() => unmatch.mutate(l.id)} title="Desfazer"><Undo2 className="h-4 w-4" /></Button>}
              </div>
            ) },
          ]} />
        )}
      </Card>

      {!!s?.imports?.length && (
        <Card title="Extratos importados">
          <DataTable rows={s.imports} columns={[
            { key: 'createdAt', label: 'Importado em', render: (i: any) => date(i.createdAt, true) }, { key: 'fileName', label: 'Arquivo' },
            { key: 'period', label: 'Período', render: (i: any) => `${date(i.periodStart)} a ${date(i.periodEnd)}` }, { key: 'accountRef', label: 'Conta' },
            { key: 'linesImported', label: 'Novos', align: 'right' }, { key: 'linesDuplicated', label: 'Repetidos', align: 'right' }, { key: 'linesAutoMatched', label: 'Automáticos', align: 'right' },
          ]} />
        </Card>
      )}

      {matching && <MatchDialog line={matching} onClose={() => setMatching(null)} />}
      {registering && <RegisterDialog line={registering} onClose={() => setRegistering(null)} />}
      <ConfirmDialog open={!!ignoring} requireReason title="Ignorar lançamento do extrato" confirmLabel="Ignorar" loading={ignore.isPending} onClose={() => setIgnoring(null)} onConfirm={(r) => ignore.mutate(r)}
        message={<>O lançamento <b>{ignoring?.description}</b> ({brl(ignoring?.amount)}) ficará marcado como ignorado, sem lançamento no sistema. Use para estornos do próprio banco ou lançamentos que se anulam.</>} />
    </div>
  );
}
