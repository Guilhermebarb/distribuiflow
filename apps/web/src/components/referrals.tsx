'use client';
import { useQuery } from '@tanstack/react-query';
import { Check, Copy, Gift, MessageCircle } from 'lucide-react';
import { useState } from 'react';
import { api } from '@/lib/api';
import { date } from '@/lib/format';
import { Badge, Button, Card, DataTable, ErrorBox, Spinner, Stat } from './ui';

/** Configurações › Indique e ganhe: link próprio, compartilhar no WhatsApp e empresas indicadas. */
export function ReferralCard() {
  const { data, error } = useQuery({ queryKey: ['referrals'], queryFn: () => api('/referrals') });
  const [copied, setCopied] = useState(false);
  if (!data) return <Card title="Indique e ganhe"><ErrorBox error={error} /><Spinner /></Card>;
  const msg = `Oi! Uso o DistribuiFlow para organizar meu depósito: caixa, estoque, fiado e pedidos num lugar só. Testa grátis por 14 dias pelo meu link: ${data.link}`;
  const copy = async () => {
    try { await navigator.clipboard.writeText(data.link); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* sem permissão: a pessoa copia na mão */ }
  };
  const rewarded = data.referred.filter((r: any) => r.rewarded).length;
  return (
    <div className="space-y-4">
      <Card title={<span className="flex items-center gap-2"><Gift className="h-4 w-4 text-brand" /> Indique e ganhe</span>}>
        <p className="text-sm">Indique o DistribuiFlow para outros depósitos, adegas e distribuidoras. <b>Quando a empresa indicada assinar, vocês dois ganham 1 mês grátis.</b> Não tem limite: cada empresa que assinar vale mais 1 mês.</p>
        <div className="mt-4 flex flex-wrap items-center gap-2 rounded-lg border border-base bg-surface-2 p-3">
          <code className="min-w-0 flex-1 truncate text-sm">{data.link}</code>
          <Button size="sm" variant="secondary" onClick={copy}>{copied ? <><Check className="h-4 w-4" /> Copiado</> : <><Copy className="h-4 w-4" /> Copiar link</>}</Button>
          <a href={`https://wa.me/?text=${encodeURIComponent(msg)}`} target="_blank" rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-1.5 text-sm font-semibold text-white hover:bg-emerald-600">
            <MessageCircle className="h-4 w-4" /> Enviar no WhatsApp
          </a>
        </div>
        <p className="mt-2 text-xs text-muted">Seu código: <b className="font-mono">{data.code}</b> (a pessoa também pode digitar o código no cadastro).</p>
        <div className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat label="Empresas indicadas" value={data.referred.length} />
          <Stat label="Já assinaram" value={rewarded} tone={rewarded ? 'success' : undefined} />
          <Stat label="Meses grátis a aplicar" value={data.freeMonthsPending} />
          <Stat label="Meses grátis já usados" value={data.freeMonthsUsed} />
        </div>
        {data.yearly && data.freeMonthsPending > 0 && <p className="mt-3 text-xs text-muted">No plano anual, nossa equipe acrescenta os meses grátis ao seu período. Se preferir, chame o suporte.</p>}
      </Card>
      <Card title="Empresas que você indicou">
        <DataTable rowKey="createdAt" rows={data.referred} empty={<p className="p-4 text-center text-sm text-muted">Ninguém se cadastrou pelo seu link ainda. Compartilhe com outros donos de depósito e adega.</p>} columns={[
          { key: 'name', label: 'Empresa' },
          { key: 'createdAt', label: 'Cadastro', render: (r: any) => date(r.createdAt) },
          { key: 'rewarded', label: 'Situação', render: (r: any) => (r.rewarded ? <Badge tone="green">Assinou: +1 mês grátis</Badge> : <Badge tone="gray">Em teste grátis</Badge>) },
        ]} />
        <p className="mt-2 text-xs text-muted">O mês grátis vale quando a empresa indicada paga a primeira mensalidade. Ele é aplicado sozinho: em teste, o teste fica 1 mês maior; no plano mensal, a próxima mensalidade não é cobrada.</p>
      </Card>
    </div>
  );
}
