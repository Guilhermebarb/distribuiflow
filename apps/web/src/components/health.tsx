'use client';
import { useQuery } from '@tanstack/react-query';
import { Activity, CheckCircle2, Database, HardDrive, RefreshCw, Send, Server, XCircle } from 'lucide-react';
import { api } from '@/lib/api';
import { date } from '@/lib/format';
import { useAction } from '@/lib/hooks';
import { Badge, Button, Card, DataTable, ErrorBox, Spinner, useToast } from './ui';

const ago = (iso?: string | null) => {
  if (!iso) return '—';
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  return m < 1 ? 'agora' : m < 60 ? `há ${m} min` : m < 1440 ? `há ${Math.round(m / 60)} h` : `há ${Math.round(m / 1440)} d`;
};

function Item({ ok, warn, icon: Icon, title, detail }: { ok: boolean; warn?: boolean; icon: any; title: string; detail: React.ReactNode }) {
  return (
    <div className="flex items-start gap-3 rounded-lg border border-base p-3">
      <Icon className="mt-0.5 h-5 w-5 shrink-0 text-muted" />
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-2 text-sm font-medium">{title} {ok ? (warn ? <Badge tone="yellow">Atenção</Badge> : <Badge tone="green">OK</Badge>) : <Badge tone="red">Problema</Badge>}</p>
        <div className="text-xs text-muted">{detail}</div>
      </div>
    </div>
  );
}

/** Painel da plataforma › Saúde. */
export function HealthPanel() {
  const toast = useToast();
  const { data, error, refetch, isFetching } = useQuery({ queryKey: ['p-health'], queryFn: () => api('/platform/health'), refetchInterval: 60_000 });
  const resolve = useAction((id: string) => api(`/platform/health/errors/${id}/resolve`, { body: {} }), { success: 'Marcado como resolvido', onSuccess: () => refetch() });
  const check = useAction(() => api('/platform/health/check', { body: {} }), { onSuccess: (r: any) => { toast.success(r.alerted ? 'Verificação feita: alerta enviado por e-mail' : 'Verificação feita: nada novo para avisar'); refetch(); } });
  const test = useAction(() => api('/platform/health/test-alert', { body: {} }), { onSuccess: (r: any) => (r.ok ? toast.success(`E-mail de teste enviado para ${r.sentTo} administrador(es)`) : toast.error(new Error(r.message))) });
  if (!data) return <><ErrorBox error={error} /><Spinner /></>;
  const h = data.host;
  const hostOk = h && !h.missing && !h.notConfigured;
  return (
    <div className="space-y-4">
      <Card title={<span className="flex items-center gap-2"><Activity className="h-4 w-4" /> Saúde do sistema</span>}
        actions={<Button size="sm" variant="ghost" loading={isFetching} onClick={() => refetch()}><RefreshCw className="h-4 w-4" /> Atualizar</Button>}>
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          <Item ok icon={Server} title="API" detail={<>No ar há {data.api.uptimeMinutes < 60 ? `${data.api.uptimeMinutes} min` : `${Math.round(data.api.uptimeMinutes / 60)} h`} · memória {data.api.memoryMb} MB · Node {data.api.node}</>} />
          <Item ok={data.database.ok} icon={Database} title="Banco de dados" detail={data.database.ok ? `Respondendo em ${data.database.latencyMs} ms` : 'Sem resposta'} />
          {hostOk ? (
            <>
              <Item ok={!h.stale && h.docker && h.problems.length === 0} icon={Server} title="Servidor (vigia)"
                detail={<>Última verificação {ago(h.checkedAt)}{h.stale ? ' — o vigia parou de rodar' : ''} · Docker {h.docker ? 'ok' : 'parado'} · contêineres {Object.entries(h.services ?? {}).map(([k, v]) => `${k} ${v ? '✓' : '✗'}`).join(' · ')}</>} />
              <Item ok={(h.diskPercent ?? 0) < 92} warn={(h.diskPercent ?? 0) >= 85} icon={HardDrive} title="Disco" detail={`${h.diskPercent ?? '?'}% usado · ${h.diskFreeGb ?? '?'} GB livres`} />
              <Item ok={!!h.lastBackupAt && Date.now() - new Date(h.lastBackupAt).getTime() < 26 * 3600_000} warn={h.restoreTestOk === false} icon={Database} title="Backup"
                detail={<>Último {ago(h.lastBackupAt)}{h.lastBackupBytes ? ` (${Math.round(h.lastBackupBytes / 1024)} KB)` : ''} · teste de restauração {h.restoreTestAt ? `${ago(h.restoreTestAt)} ${h.restoreTestOk ? '✓' : '✗'}` : 'ainda não rodou'}</>} />
            </>
          ) : (
            <Item ok={false} icon={Server} title="Servidor (vigia)" detail={h?.notConfigured ? 'Vigia não configurado neste ambiente.' : 'O vigia ainda não gravou o estado do servidor.'} />
          )}
        </div>
        {hostOk && [...h.problems, ...h.warnings, ...h.actions].length > 0 && (
          <ul className="mt-3 space-y-1 text-sm">
            {h.problems.map((p: string) => <li key={p} className="flex gap-2 text-danger"><XCircle className="mt-0.5 h-4 w-4 shrink-0" />{p}</li>)}
            {h.warnings.map((p: string) => <li key={p} className="flex gap-2 text-warning"><XCircle className="mt-0.5 h-4 w-4 shrink-0" />{p}</li>)}
            {h.actions.map((p: string) => <li key={p} className="flex gap-2 text-success"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />Corrigido automaticamente: {p}</li>)}
          </ul>
        )}
        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-base pt-3 text-sm">
          <p className="mr-auto text-muted">Alertas vão por e-mail para os administradores da plataforma{data.lastAlertAt ? ` · último ${ago(data.lastAlertAt)}` : ''}. Verificação automática a cada 10 min; site fora do ar é avisado pelo vigia externo do GitHub.</p>
          <Button size="sm" variant="secondary" loading={check.isPending} onClick={() => check.mutate(undefined)}>Verificar agora</Button>
          <Button size="sm" variant="ghost" loading={test.isPending} onClick={() => test.mutate(undefined)}><Send className="h-4 w-4" /> Testar e-mail de alerta</Button>
        </div>
      </Card>

      <Card title={`Erros do sistema · ${data.errorsLast24h} nas últimas 24 h`}>
        <DataTable rows={data.errors} empty={<p className="flex items-center gap-2 text-sm text-success"><CheckCircle2 className="h-4 w-4" /> Nenhum erro interno em aberto.</p>} columns={[
          { key: 'path', label: 'Onde', render: (e: any) => <span className="font-mono text-xs">{e.method} {e.path}</span> },
          { key: 'message', label: 'Erro', render: (e: any) => <span className="line-clamp-2 text-xs">{e.message}</span> },
          { key: 'count', label: 'Vezes', align: 'right' },
          { key: 'lastSeenAt', label: 'Última vez', render: (e: any) => <span title={date(e.lastSeenAt, true)}>{ago(e.lastSeenAt)}</span> },
          { key: 'lastErrorId', label: 'Código', render: (e: any) => <span className="font-mono text-[10px] text-muted">{e.lastErrorId?.slice(0, 8)}</span> },
          { key: 'a', label: '', align: 'right', render: (e: any) => <Button size="sm" variant="ghost" onClick={() => resolve.mutate(e.id)}>Resolvido</Button> },
        ]} />
        <p className="mt-2 text-xs text-muted">O "código" é o mesmo que o usuário vê na mensagem de erro; use-o para localizar o caso. Erros iguais são agrupados; um erro marcado como resolvido volta a avisar se acontecer de novo.</p>
      </Card>
    </div>
  );
}
