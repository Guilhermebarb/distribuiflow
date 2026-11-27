'use client';
import { useQuery } from '@tanstack/react-query';
import { Activity, CheckCircle2, Database, Gauge, Globe, HardDrive, RefreshCw, Send, Server, XCircle } from 'lucide-react';
import { api } from '@/lib/api';
import { date } from '@/lib/format';
import { useAction } from '@/lib/hooks';
import { Badge, Button, Card, DataTable, ErrorBox, Spinner, Stat, useToast } from './ui';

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

const ms = (v?: number | null) => (v == null ? '—' : v >= 1000 ? `${(v / 1000).toFixed(1).replace('.', ',')} s` : `${v} ms`);
const hh = (iso: string) => new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' });

/** Acessos e velocidade da API (agregados por hora; sem dados pessoais). */
function TrafficCard() {
  const { data, error } = useQuery({ queryKey: ['p-traffic'], queryFn: () => api('/platform/health/traffic'), refetchInterval: 60_000 });
  if (!data) return <Card title="Acessos e velocidade"><ErrorBox error={error} /><Spinner /></Card>;
  const max = Math.max(1, ...data.hourly.map((h: any) => h.requests));
  const p95 = data.last24h.p95Ms;
  const tone = p95 == null ? undefined : p95 > 2000 ? 'danger' : p95 > 1000 ? 'warning' : 'success';
  return (
    <Card title={<span className="flex items-center gap-2"><Gauge className="h-4 w-4" /> Acessos e velocidade</span>}>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Stat label="Acessos (24 h)" value={data.last24h.requests.toLocaleString('pt-BR')} hint={data.peakHour?.requests ? `pico ${data.peakHour.requests} às ${hh(data.peakHour.hour)}` : undefined} />
        <Stat label="Acessos (7 dias)" value={data.last7d.requests.toLocaleString('pt-BR')} />
        <Stat label="Tempo médio (24 h)" value={ms(data.last24h.avgMs)} />
        <Stat label="95% respondem em até" value={ms(p95)} tone={tone as any} hint="meta: menos de 1 s" />
        <Stat label="Erros do servidor (24 h)" value={data.last24h.errors5xx} tone={data.last24h.errors5xx ? 'danger' : undefined} hint={`${data.last24h.errors4xx} recusados (4xx)`} />
        <Stat label="Tempo médio (7 dias)" value={ms(data.last7d.avgMs)} />
      </div>
      <div className="mt-4">
        <p className="mb-1 text-xs text-muted">Acessos por hora — últimas 24 h</p>
        {data.hourly.length ? (
          <div className="flex h-28 items-end gap-1 rounded-lg bg-surface-2 p-2">
            {data.hourly.map((h: any) => (
              <div key={h.hour} className="group relative flex flex-1 flex-col items-center justify-end" title={`${hh(h.hour)} · ${h.requests} acessos · média ${ms(h.avgMs)}${h.errors ? ` · ${h.errors} erro(s)` : ''}`}>
                <div className={`w-full rounded-t ${h.errors ? 'bg-danger' : (h.p95Ms ?? 0) > 1000 ? 'bg-warning' : 'bg-brand'}`} style={{ height: `${Math.max(4, (h.requests / max) * 100)}%` }} />
              </div>
            ))}
          </div>
        ) : <p className="text-sm text-muted">Ainda sem acessos registrados.</p>}
        <p className="mt-1 text-[11px] text-muted">Azul: normal · amarelo: hora com lentidão (acima de 1 s) · vermelho: hora com erro do servidor.</p>
      </div>
      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <div>
          <p className="mb-1 text-sm font-medium">Rotas mais lentas (7 dias)</p>
          <DataTable rowKey="path" rows={data.slowestRoutes} empty={<p className="text-xs text-muted">Sem dados suficientes ainda.</p>} columns={[
            { key: 'path', label: 'Rota', render: (r: any) => <span className="font-mono text-xs">{r.method} {r.path}</span> },
            { key: 'avgMs', label: 'Média', align: 'right', render: (r: any) => ms(r.avgMs) },
            { key: 'maxMs', label: 'Pior', align: 'right', render: (r: any) => ms(r.maxMs) },
            { key: 'slow', label: '> 1 s', align: 'right' },
          ]} />
        </div>
        <div>
          <p className="mb-1 text-sm font-medium">Rotas mais usadas (7 dias)</p>
          <DataTable rowKey="path" rows={data.busiestRoutes} empty={<p className="text-xs text-muted">Sem dados ainda.</p>} columns={[
            { key: 'path', label: 'Rota', render: (r: any) => <span className="font-mono text-xs">{r.method} {r.path}</span> },
            { key: 'count', label: 'Acessos', align: 'right', render: (r: any) => r.count.toLocaleString('pt-BR') },
            { key: 'avgMs', label: 'Média', align: 'right', render: (r: any) => ms(r.avgMs) },
          ]} />
        </div>
      </div>
      {data.slowQueries?.length > 0 && (
        <div className="mt-4">
          <p className="mb-1 text-sm font-medium">Consultas mais lentas do banco (desde a última reinicialização)</p>
          <DataTable rowKey="query" rows={data.slowQueries} columns={[
            { key: 'query', label: 'Consulta', render: (q: any) => <span className="line-clamp-2 font-mono text-[11px]">{q.query}</span> },
            { key: 'meanMs', label: 'Média', align: 'right', render: (q: any) => ms(q.meanMs) },
            { key: 'maxMs', label: 'Pior', align: 'right', render: (q: any) => ms(q.maxMs) },
            { key: 'calls', label: 'Vezes', align: 'right', render: (q: any) => q.calls.toLocaleString('pt-BR') },
          ]} />
        </div>
      )}
      <p className="mt-3 text-xs text-muted">Quando os "95%" passarem de 1 s com frequência nos horários de pico, é hora de aumentar o servidor. Os números não guardam quem acessou nem dados das empresas.</p>
    </Card>
  );
}

const SOURCE_LABELS: Record<string, string> = { google: 'Google', bing: 'Bing', instagram: 'Instagram', facebook: 'Facebook', whatsapp: 'WhatsApp', linkedin: 'LinkedIn', x: 'X (Twitter)', youtube: 'YouTube', status: 'Página de status', ia: 'ChatGPT e outras IAs', direto: 'Direto (digitou o endereço)', site: 'Site' };

/** Site e cadastros: visitas do site público, de onde vieram e quantas viraram cadastro (30 dias). */
function SiteCard() {
  const { data, error } = useQuery({ queryKey: ['p-site'], queryFn: () => api('/platform/health/site'), refetchInterval: 5 * 60_000 });
  if (!data) return <Card title="Site e cadastros"><ErrorBox error={error} /><Spinner /></Card>;
  const f = data.funnel;
  const max = Math.max(1, ...data.daily.map((d: any) => d.visit));
  const pctTxt = (v: number | null) => (v == null ? '—' : `${String(v).replace('.', ',')}%`);
  return (
    <Card title={<span className="flex items-center gap-2"><Globe className="h-4 w-4" /> Site e cadastros · últimos 30 dias</span>}>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        <Stat label="Visitas ao site" value={f.visits.toLocaleString('pt-BR')} hint={`${data.totals.pageview.toLocaleString('pt-BR')} páginas vistas`} />
        <Stat label="Cliques em Teste grátis" value={f.signupClicks.toLocaleString('pt-BR')} hint={`${pctTxt(f.clickRate)} das visitas`} />
        <Stat label="Cadastros pelo site" value={f.signups.toLocaleString('pt-BR')} hint={`${pctTxt(f.signupRate)} das visitas`} tone={f.signups ? 'success' : undefined} />
        <Stat label="Empresas criadas" value={f.companiesCreated} hint="no sistema, por qualquer caminho" />
        <Stat label="Assinaturas ativas" value={f.activeSubscriptions} hint="clientes pagando hoje" />
      </div>
      <div className="mt-4">
        <p className="mb-1 text-xs text-muted">Visitas por dia</p>
        <div className="flex h-24 items-end gap-0.5 rounded-lg bg-surface-2 p-2">
          {data.daily.map((d: any) => (
            <div key={d.day} className="flex flex-1 flex-col justify-end" title={`${new Date(d.day + 'T12:00:00').toLocaleDateString('pt-BR')} · ${d.visit} visitas · ${d.signup} cadastro(s)`}>
              <div className={`w-full rounded-t ${d.signup ? 'bg-success' : 'bg-brand'}`} style={{ height: `${Math.max(3, (d.visit / max) * 100)}%` }} />
            </div>
          ))}
        </div>
        <p className="mt-1 text-[11px] text-muted">Verde: dia com cadastro. Sem cookies e sem dados pessoais: só contagens.</p>
      </div>
      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <div>
          <p className="mb-1 text-sm font-medium">De onde vieram</p>
          <DataTable rowKey="source" rows={data.sources} empty={<p className="text-xs text-muted">Ainda sem visitas registradas.</p>} columns={[
            { key: 'source', label: 'Origem', render: (r: any) => SOURCE_LABELS[r.source] ?? r.source },
            { key: 'visits', label: 'Visitas', align: 'right' },
            { key: 'signups', label: 'Cadastros', align: 'right' },
          ]} />
        </div>
        <div>
          <p className="mb-1 text-sm font-medium">Páginas mais vistas</p>
          <DataTable rowKey="path" rows={data.pages} empty={<p className="text-xs text-muted">Ainda sem visitas registradas.</p>} columns={[
            { key: 'path', label: 'Página', render: (r: any) => <span className="font-mono text-xs">{r.path === '/' ? '/ (página inicial)' : r.path}</span> },
            { key: 'views', label: 'Vistas', align: 'right' },
          ]} />
        </div>
      </div>
      <p className="mt-3 text-xs text-muted">Dica: em links de campanha, acrescente <span className="font-mono">?origem=nome</span> (ex.: distribuiflow.tech/?origem=panfleto) para ver aqui quantas visitas e cadastros cada campanha trouxe.</p>
    </Card>
  );
}

/** Satisfação (NPS) dos proprietários: notas e comentários dos últimos 180 dias. */
export function NpsPanel() {
  const { data, error } = useQuery({ queryKey: ['p-nps'], queryFn: () => api('/platform/nps') });
  if (!data) return <Card title="Satisfação dos clientes"><ErrorBox error={error} /><Spinner /></Card>;
  const tone = data.nps == null ? undefined : data.nps >= 50 ? 'success' : data.nps >= 0 ? 'warning' : 'danger';
  return (
    <Card title="Satisfação dos clientes (NPS) · últimos 180 dias">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <Stat label="NPS" value={data.nps ?? '—'} tone={tone as any} hint="% promotores − % detratores" />
        <Stat label="Respostas" value={data.total} />
        <Stat label="Promotores (9–10)" value={data.promoters} tone={data.promoters ? 'success' : undefined} />
        <Stat label="Neutros (7–8)" value={data.passives} />
        <Stat label="Detratores (0–6)" value={data.detractors} tone={data.detractors ? 'danger' : undefined} />
      </div>
      <div className="mt-4">
        <DataTable rowKey="createdAt" rows={data.responses} empty={<p className="p-4 text-center text-sm text-muted">Ainda sem respostas. A pesquisa aparece para o proprietário depois de 30 dias de uso.</p>} columns={[
          { key: 'createdAt', label: 'Data', render: (r: any) => date(r.createdAt) },
          { key: 'tenant', label: 'Empresa' },
          { key: 'score', label: 'Nota', align: 'right', render: (r: any) => <span className={r.score >= 9 ? 'font-bold text-success' : r.score <= 6 ? 'font-bold text-danger' : 'font-semibold'}>{r.score}</span> },
          { key: 'comment', label: 'Comentário', render: (r: any) => <span className="text-xs">{r.comment ?? '—'}</span> },
        ]} />
      </div>
      <p className="mt-2 text-xs text-muted">Notas de 0 a 6 chegam por e-mail para os administradores na hora. Quem dá 9 ou 10 é convidado a avaliar no Google.</p>
    </Card>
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

      <SiteCard />

      <TrafficCard />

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
