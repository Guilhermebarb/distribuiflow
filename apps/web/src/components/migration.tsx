'use client';
import { ArrowRight, CheckCircle2, FileSpreadsheet, Upload } from 'lucide-react';
import { useState } from 'react';
import { api } from '@/lib/api';
import { cn } from '@/lib/format';
import { useAction } from '@/lib/hooks';
import { Badge, Button, Card, DataTable, ErrorBox, Field, Select } from './ui';

/**
 * Configurações › Trazer do sistema antigo: planilha exportada de outro sistema → "qual coluna é qual" →
 * conferir → importar. Ordem recomendada: produtos, clientes, fornecedores, estoque, fiado, contas a pagar, cascos.
 */
type F = { key: string; label: string; required?: boolean; aka?: string[] };
type Kind = { id: string; title: string; text: string; endpoint: string; dry: boolean; fields: F[] };

const KINDS: Kind[] = [
  { id: 'produtos', title: '1. Produtos', text: 'Código, descrição, preço e custo.', endpoint: '/products/import', dry: false, fields: [
    { key: 'sku', label: 'Código do produto', required: true, aka: ['codigo', 'cod', 'codigo_produto', 'referencia', 'ref', 'cod_produto', 'id'] },
    { key: 'descricao', label: 'Descrição', required: true, aka: ['produto', 'nome', 'nome_produto', 'descricao_produto', 'item'] },
    { key: 'preco', label: 'Preço de venda', aka: ['preco_venda', 'venda', 'valor_venda', 'preco_de_venda', 'pv', 'valor'] },
    { key: 'custo', label: 'Custo', aka: ['preco_custo', 'valor_custo', 'custo_unitario', 'pc', 'preco_compra'] },
    { key: 'categoria', label: 'Categoria', aka: ['grupo', 'departamento', 'secao'] },
    { key: 'unidade', label: 'Unidade (UN, CX…)', aka: ['un', 'und', 'unid', 'medida'] },
    { key: 'codigo_barras', label: 'Código de barras', aka: ['ean', 'gtin', 'cod_barras', 'codigo_de_barras', 'barras'] },
    { key: 'estoque_minimo', label: 'Estoque mínimo', aka: ['minimo', 'est_minimo', 'estoque_min'] },
    { key: 'ncm', label: 'NCM', aka: ['cod_ncm'] },
  ] },
  { id: 'clientes', title: '2. Clientes', text: 'Nome, telefone, documento e endereço.', endpoint: '/customers/import', dry: false, fields: [
    { key: 'nome', label: 'Nome', required: true, aka: ['cliente', 'razao_social', 'nome_cliente', 'nome_razao_social'] },
    { key: 'telefone', label: 'Telefone', aka: ['fone', 'celular', 'tel', 'telefone1'] },
    { key: 'whatsapp', label: 'WhatsApp', aka: ['zap', 'whats'] },
    { key: 'cpf_cnpj', label: 'CPF/CNPJ', aka: ['cpf', 'cnpj', 'documento', 'doc', 'cpf_cnpj_cliente'] },
    { key: 'email', label: 'E-mail', aka: ['e_mail'] },
    { key: 'logradouro', label: 'Endereço (rua)', aka: ['endereco', 'rua'] },
    { key: 'numero', label: 'Número', aka: ['num', 'nro'] },
    { key: 'bairro', label: 'Bairro' },
    { key: 'cidade', label: 'Cidade', aka: ['municipio'] },
    { key: 'uf', label: 'UF', aka: ['estado'] },
    { key: 'cep', label: 'CEP' },
    { key: 'limite_credito', label: 'Limite de crédito (fiado)', aka: ['limite', 'credito'] },
  ] },
  { id: 'fornecedores', title: '3. Fornecedores', text: 'Nome, CNPJ e contato.', endpoint: '/migration/suppliers', dry: true, fields: [
    { key: 'nome', label: 'Nome', required: true, aka: ['fornecedor', 'razao_social', 'nome_fornecedor'] },
    { key: 'fantasia', label: 'Nome fantasia', aka: ['nome_fantasia'] },
    { key: 'cpf_cnpj', label: 'CNPJ/CPF', aka: ['cnpj', 'cpf', 'documento', 'doc'] },
    { key: 'telefone', label: 'Telefone', aka: ['fone', 'celular', 'tel'] },
    { key: 'email', label: 'E-mail', aka: ['e_mail'] },
  ] },
  { id: 'estoque', title: '4. Estoque atual', text: 'Quantidade de cada produto hoje (na unidade base).', endpoint: '/migration/stock', dry: true, fields: [
    { key: 'sku', label: 'Código do produto', aka: ['codigo', 'cod', 'codigo_produto', 'referencia', 'ref'] },
    { key: 'codigo_barras', label: 'ou Código de barras', aka: ['ean', 'gtin', 'cod_barras', 'codigo_de_barras'] },
    { key: 'quantidade', label: 'Quantidade', required: true, aka: ['estoque', 'saldo', 'qtd', 'qtde', 'estoque_atual', 'quant'] },
  ] },
  { id: 'fiado', title: '5. Fiado (a receber)', text: 'Quem deve quanto e quando vence.', endpoint: '/migration/receivables', dry: true, fields: [
    { key: 'cliente', label: 'Cliente (nome)', aka: ['nome', 'nome_cliente', 'razao_social'] },
    { key: 'cpf_cnpj', label: 'CPF/CNPJ', aka: ['cpf', 'cnpj', 'documento', 'doc'] },
    { key: 'telefone', label: 'Telefone', aka: ['fone', 'celular', 'tel'] },
    { key: 'valor', label: 'Valor devido', required: true, aka: ['valor_devido', 'saldo', 'debito', 'total', 'valor_aberto', 'em_aberto'] },
    { key: 'vencimento', label: 'Vencimento', aka: ['venc', 'data_vencimento', 'vence', 'dt_vencimento'] },
    { key: 'descricao', label: 'Descrição', aka: ['historico', 'obs', 'observacao'] },
  ] },
  { id: 'pagar', title: '6. Contas a pagar', text: 'Boletos e contas em aberto.', endpoint: '/migration/payables', dry: true, fields: [
    { key: 'fornecedor', label: 'Fornecedor (nome)', aka: ['nome', 'razao_social', 'credor'] },
    { key: 'cpf_cnpj', label: 'CNPJ/CPF', aka: ['cnpj', 'cpf', 'documento'] },
    { key: 'valor', label: 'Valor', required: true, aka: ['valor_aberto', 'saldo', 'total'] },
    { key: 'vencimento', label: 'Vencimento', required: true, aka: ['venc', 'data_vencimento', 'vence', 'dt_vencimento'] },
    { key: 'descricao', label: 'Descrição', aka: ['historico', 'obs'] },
    { key: 'documento', label: 'Nº do documento', aka: ['nota', 'numero_documento', 'boleto', 'nf'] },
  ] },
  { id: 'cascos', title: '7. Cascos com clientes', text: 'Quantos vasilhames cada cliente tem.', endpoint: '/migration/containers', dry: true, fields: [
    { key: 'cliente', label: 'Cliente (nome)', aka: ['nome', 'nome_cliente'] },
    { key: 'cpf_cnpj', label: 'CPF/CNPJ', aka: ['cpf', 'cnpj', 'documento'] },
    { key: 'telefone', label: 'Telefone', aka: ['fone', 'celular'] },
    { key: 'vasilhame', label: 'Vasilhame (nome igual ao cadastro)', required: true, aka: ['casco', 'tipo', 'embalagem'] },
    { key: 'quantidade', label: 'Quantidade', required: true, aka: ['qtd', 'qtde', 'saldo'] },
  ] },
];

const norm = (h: string) => h.normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
function guess(fields: F[], headers: string[]) {
  const used = new Set<string>();
  const out: Record<string, string> = {};
  for (const f of fields) {
    const h = [f.key, ...(f.aka ?? [])].map(norm).find((c) => headers.includes(c) && !used.has(c));
    if (h) { out[f.key] = h; used.add(h); }
  }
  return out;
}
const toBase64 = (file: File) => new Promise<string>((res, rej) => {
  const r = new FileReader();
  r.onload = () => res(String(r.result).split(',')[1] ?? '');
  r.onerror = () => rej(new Error('Não foi possível ler o arquivo'));
  r.readAsDataURL(file);
});

export function MigrationWizard() {
  const [kind, setKind] = useState<Kind>(KINDS[0]);
  const [file, setFile] = useState<{ name: string; data: string } | null>(null);
  const [preview, setPreview] = useState<{ headers: string[]; sample: any[]; total: number } | null>(null);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [result, setResult] = useState<any>(null);

  const reset = (k?: Kind) => { if (k) setKind(k); setFile(null); setPreview(null); setMapping({}); setResult(null); };
  const load = useAction(async (f: File) => {
    const data = await toBase64(f);
    const pv = await api('/migration/preview', { body: { file: data, fileName: f.name } });
    setFile({ name: f.name, data }); setPreview(pv); setMapping(guess(kind.fields, pv.headers)); setResult(null);
    return pv;
  }, {});
  const missing = kind.fields.filter((f) => f.required && !mapping[f.key]).map((f) => f.label);
  const run = useAction((dryRun: boolean) => api(kind.endpoint, { body: { file: file!.data, fileName: file!.name, mapping, ...(kind.dry ? { dryRun } : {}) } }), {
    onSuccess: (r: any) => setResult(r),
  });
  const rows: any[] = result?.results ?? [];
  const errors = rows.filter((r) => r.status === 'error');
  const okCount = rows.length - errors.length;

  return (
    <div className="space-y-4">
      <Card>
        <p className="text-sm">Vindo de outro sistema? Exporte as planilhas dele (Excel ou CSV) e traga tudo para cá, na ordem abaixo. <b>Histórico de vendas antigas não é migrado</b>: guarde o relatório do sistema antigo; o que está em aberto (estoque, fiado, contas) vem.</p>
        <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {KINDS.map((k) => (
            <button key={k.id} type="button" onClick={() => reset(k)} className={cn('rounded-lg border p-3 text-left transition', kind.id === k.id ? 'border-brand bg-brand/5' : 'border-base hover:border-brand')}>
              <p className="text-sm font-semibold">{k.title}</p><p className="text-xs text-muted">{k.text}</p>
            </button>
          ))}
        </div>
      </Card>

      <Card title={<span className="flex items-center gap-2"><FileSpreadsheet className="h-4 w-4" /> {kind.title.replace(/^\d+\.\s*/, '')}</span>}>
        <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-dashed border-base px-4 py-3 text-sm hover:border-brand">
          <Upload className="h-4 w-4" /> {load.isPending ? 'Lendo planilha…' : file ? `Trocar arquivo (${file.name})` : 'Escolher planilha (.xlsx ou .csv)'}
          <input type="file" accept=".xlsx,.csv,text/csv" className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; if (f) load.mutate(f); e.target.value = ''; }} />
        </label>
        <ErrorBox error={load.error} />

        {preview && (
          <div className="mt-4 space-y-3">
            <p className="text-sm text-muted">{preview.total} linha(s) encontradas. Diga qual coluna da sua planilha corresponde a cada campo (já tentamos adivinhar):</p>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {kind.fields.map((f) => (
                <Field key={f.key} label={`${f.label}${f.required ? ' *' : ''}`}>
                  <Select value={mapping[f.key] ?? ''} onChange={(e) => { setMapping({ ...mapping, [f.key]: e.target.value }); setResult(null); }}>
                    <option value="">— não tem —</option>
                    {preview.headers.map((h) => <option key={h} value={h}>{h}{preview.sample[0]?.[h] ? ` (ex.: ${String(preview.sample[0][h]).slice(0, 24)})` : ''}</option>)}
                  </Select>
                </Field>
              ))}
            </div>
            {missing.length > 0 && <p className="text-sm text-danger">Falta escolher: {missing.join(', ')}</p>}
            <div className="flex flex-wrap gap-2">
              {kind.dry && <Button variant="secondary" disabled={missing.length > 0} loading={run.isPending && run.variables === true} onClick={() => run.mutate(true)}>Conferir (sem gravar)</Button>}
              <Button disabled={missing.length > 0} loading={run.isPending && run.variables === false} onClick={() => run.mutate(false)}><ArrowRight className="h-4 w-4" /> Importar</Button>
            </div>
            <ErrorBox error={run.error} />
          </div>
        )}

        {result && (
          <div className="mt-4 space-y-2">
            <p className="flex flex-wrap items-center gap-2 text-sm">
              {result.dryRun ? <Badge tone="blue">Conferência: nada foi gravado</Badge> : <Badge tone="green"><CheckCircle2 className="mr-1 inline h-3 w-3" />Importado</Badge>}
              <span><b>{okCount}</b> linha(s) ok</span>{errors.length > 0 && <span className="text-danger"><b>{errors.length}</b> com problema</span>}
            </p>
            {errors.length > 0 && (
              <DataTable rows={errors.slice(0, 200)} rowKey="line" columns={[
                { key: 'line', label: 'Linha', align: 'right' },
                { key: 'message', label: 'Problema', render: (r: any) => <span className="text-sm">{r.message}</span> },
              ]} />
            )}
            {result.dryRun && errors.length === 0 && <p className="text-sm text-success">Tudo certo. Clique em <b>Importar</b> para gravar.</p>}
          </div>
        )}
      </Card>
    </div>
  );
}
