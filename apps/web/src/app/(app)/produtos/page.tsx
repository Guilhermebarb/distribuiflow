'use client';
import { useQuery } from '@tanstack/react-query';
import { Download, Pencil, Plus, Trash2, Upload } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { usePerm } from '@/components/providers';
import { Badge, Button, Card, ConfirmDialog, DataTable, Empty, ErrorBox, Field, Input, Modal, PageHeader, Pagination, Select, Spinner, Textarea, useToast } from '@/components/ui';
import { ExportButtons, SpreadsheetImport } from '@/components/spreadsheet';
import { ProductPhoto } from '@/components/product-photo';
import { KitEditor } from '@/components/kit-editor';
import { BarcodeFill, BarcodeInfo, packageCode } from '@/components/barcode-fill';
import { formatNcm, suggestNcm } from '@distribuiflow/shared';
import { api, download } from '@/lib/api';
import { brl, date, num, parseDecimal, pct } from '@/lib/format';
import { useAction, useList } from '@/lib/hooks';

/** Dados fiscais próprios do produto (gás GLP: grupo da ANP). Tudo opcional, definido com o contador. */
type Fx = { cfopNfce: string; cfopNfe: string; icms: string; isFuel: boolean; codigo: string; descricao: string; glp: string; gnn: string; gni: string; partida: string; kg: string };
function fxFrom(fd: any, ncm?: string): Fx {
  const a = fd?.anp;
  const gas = !a && String(ncm ?? '').startsWith('2711');
  return {
    cfopNfce: fd?.cfopNfce ?? '', cfopNfe: fd?.cfopNfe ?? '', icms: fd?.icmsSituacaoTributaria ?? '', isFuel: !!a || gas,
    codigo: a?.codigo ?? (gas ? '210203001' : ''), descricao: a?.descricao ?? (gas ? 'GLP' : ''),
    glp: a?.percentualGlp ?? (gas ? '100' : ''), gnn: a?.percentualGasNaturalNacional ?? (gas ? '0' : ''), gni: a?.percentualGasNaturalImportado ?? (gas ? '0' : ''),
    partida: a?.valorPartida ?? '', kg: a?.kgPorUnidade ?? '',
  };
}
function fxBody(x: Fx) {
  const dec = (v: string) => (v.trim() === '' ? null : v.replace(',', '.'));
  const anp = x.isFuel && x.codigo ? {
    codigo: x.codigo.replace(/\D/g, ''), descricao: x.descricao || 'GLP', percentualGlp: dec(x.glp), percentualGasNaturalNacional: dec(x.gnn),
    percentualGasNaturalImportado: dec(x.gni), valorPartida: dec(x.partida), kgPorUnidade: dec(x.kg),
  } : null;
  const out = { cfopNfce: x.cfopNfce || null, cfopNfe: x.cfopNfe || null, icmsSituacaoTributaria: x.icms || null, anp };
  return Object.values(out).some((v) => v) ? out : null;
}

type Unit = { code: string; name: string; factor: string; salePrice?: string; barcode?: string; forSale: boolean; forPurchase: boolean };
const emptyForm = {
  sku: '', description: '', categoryId: '', brand: '', mainSupplierId: '', baseUnit: 'UN', costPrice: '0', salePrice: '0', wholesalePrice: '', wholesaleMinQty: '',
  minStock: '0', maxStock: '', location: '', ncm: '', cest: '', barcode: '', priceChangeReason: '', tracksLots: false as boolean,
};

function ProductForm({ product, onClose }: { product?: any; onClose: () => void }) {
  const can = usePerm();
  const editing = !!product;
  const [f, setF] = useState<typeof emptyForm>(() =>
    product
      ? { ...emptyForm, ...Object.fromEntries(Object.entries(product).map(([k, v]) => [k, v ?? ''])) as any, barcode: product.barcodes?.find((b: any) => !b.productUnitId)?.code ?? '', priceChangeReason: '' }
      : emptyForm,
  );
  const [units, setUnits] = useState<Unit[]>([]);
  const [fx, setFx] = useState<Fx>(() => fxFrom(product?.fiscalData, product?.ncm));
  const [fxOpen, setFxOpen] = useState(() => !!product?.fiscalData || String(product?.ncm ?? '').startsWith('2711'));
  const setX = (k: keyof Fx) => (e: any) => setFx({ ...fx, [k]: e.target.value });
  const [pendingPhoto, setPendingPhoto] = useState<string | null>(null);
  const [found, setFound] = useState<{ info: BarcodeInfo; photo: string | null } | null>(null);
  const [usePhoto, setUsePhoto] = useState(true);
  // Dados da base de produtos: preenche só o que ainda está vazio (não apaga o que o usuário digitou).
  const applyFound = (info: BarcodeInfo, photo: string | null) => {
    setFound({ info, photo });
    setF((cur) => ({
      ...cur, sku: cur.sku || info.gtin, description: cur.description || info.description, brand: cur.brand || info.brand || '',
      ncm: cur.ncm || info.ncm || '', cest: cur.cest || info.cest || '',
    }));
  };
  const addPackage = (pk: BarcodeInfo['packages'][number]) => {
    if (units.some((u) => u.barcode === pk.gtin)) return;
    let code = packageCode(pk.type);
    if (units.some((u) => u.code === code)) code = `${code}${pk.quantity}`;
    setUnits([...units, { code, name: pk.type, factor: String(pk.quantity), barcode: pk.gtin, forSale: true, forPurchase: true }]);
  };
  const cats = useQuery({ queryKey: ['categories'], queryFn: () => api('/categories') });
  const sups = useQuery({ queryKey: ['suppliers-all'], queryFn: () => api('/suppliers', { query: { pageSize: 200 } }), enabled: can('suppliers.view') });
  const set = (k: keyof typeof emptyForm) => (e: any) => setF({ ...f, [k]: e.target.value });
  const dec = (v: string) => (v === '' ? undefined : parseDecimal(v));

  const save = useAction(
    async () => {
      const body: any = {
        sku: f.sku, description: f.description, categoryId: f.categoryId || null, brand: f.brand || null, mainSupplierId: f.mainSupplierId || null,
        baseUnit: f.baseUnit, costPrice: parseDecimal(String(f.costPrice)), salePrice: parseDecimal(String(f.salePrice)), wholesalePrice: dec(String(f.wholesalePrice)) ?? null,
        wholesaleMinQty: dec(String(f.wholesaleMinQty)) ?? null, minStock: parseDecimal(String(f.minStock)) || '0', maxStock: dec(String(f.maxStock)) ?? null,
        location: f.location || null, ncm: f.ncm || null, cest: f.cest || null, tracksLots: !!f.tracksLots,
        fiscalData: fxBody(fx),
      };
      if (editing) return api(`/products/${product.id}`, { method: 'PATCH', body: { ...body, priceChangeReason: f.priceChangeReason || undefined } });
      const created = await api('/products', {
        body: { ...body, barcodes: f.barcode ? [f.barcode] : [], units: units.filter((u) => u.code).map((u) => ({ ...u, factor: parseDecimal(u.factor), salePrice: u.salePrice ? parseDecimal(u.salePrice) : null, barcode: u.barcode || undefined })) },
      });
      // Foto escolhida no cadastro novo: envia logo depois de criar o produto.
      const photo = pendingPhoto ?? (usePhoto ? found?.photo : null);
      if (photo) await api(`/products/${created.id}/image`, { body: { data: photo } }).catch(() => undefined);
      return created;
    },
    { success: editing ? 'Produto atualizado' : 'Produto cadastrado', invalidate: ['/products'], onSuccess: onClose },
  );
  const margin = Number(parseDecimal(String(f.salePrice))) > 0 ? ((Number(parseDecimal(String(f.salePrice))) - Number(parseDecimal(String(f.costPrice)))) / Number(parseDecimal(String(f.salePrice)))) * 100 : 0;

  return (
    <Modal open onClose={onClose} title={editing ? `Editar ${product.sku}` : 'Novo produto'} size="xl"
      footer={<><Button variant="secondary" onClick={onClose}>Cancelar</Button><Button loading={save.isPending} onClick={() => save.mutate(undefined)}>Salvar</Button></>}>
      {!editing && (
        <div className="mb-4 space-y-2">
          <BarcodeFill value={f.barcode} onChange={(v) => setF({ ...f, barcode: v })} onFound={applyFound} />
          {found && (found.photo || found.info.packages.length > 0) && (
            <div className="flex flex-wrap items-center gap-3 text-sm">
              {found.photo && !pendingPhoto && (
                <label className="flex items-center gap-2">
                  <img src={found.photo} alt="" className="h-12 w-12 rounded border border-base object-contain" />
                  <input type="checkbox" checked={usePhoto} onChange={(e) => setUsePhoto(e.target.checked)} /> Usar esta foto
                </label>
              )}
              {found.info.packages.map((pk) => (
                <Button key={pk.gtin} size="sm" variant="secondary" disabled={units.some((u) => u.barcode === pk.gtin)} onClick={() => addPackage(pk)}>
                  <Plus className="h-4 w-4" /> {pk.type} com {pk.quantity}
                </Button>
              ))}
            </div>
          )}
        </div>
      )}
      <div className="mb-4">
        <ProductPhoto productId={product?.id} imageUrl={product?.imageUrl} onPending={setPendingPhoto} disabled={!can('products.manage')} />
      </div>
      <div className="grid gap-3 md:grid-cols-4">
        <Field label="SKU *"><Input value={f.sku} onChange={set('sku')} /></Field>
        <Field label="Descrição *" className="md:col-span-3"><Input value={f.description} onChange={set('description')} /></Field>
        <Field label="Categoria"><Select value={f.categoryId} onChange={set('categoryId')}><option value="">—</option>{cats.data?.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
        <Field label="Marca"><Input value={f.brand} onChange={set('brand')} /></Field>
        <Field label="Fornecedor principal"><Select value={f.mainSupplierId} onChange={set('mainSupplierId')}><option value="">—</option>{sups.data?.items?.map((s: any) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
        <Field label="Unidade base *" hint="Unidade do estoque (UN, KG, L…)"><Input value={f.baseUnit} onChange={set('baseUnit')} disabled={editing} /></Field>
        <Field label="Custo unitário (R$)"><Input inputMode="decimal" value={f.costPrice} onChange={set('costPrice')} disabled={editing && !can('products.price')} /></Field>
        <Field label="Preço de venda (R$)" hint={`Margem: ${pct(margin.toFixed(2))}`}><Input inputMode="decimal" value={f.salePrice} onChange={set('salePrice')} disabled={editing && !can('products.price')} /></Field>
        <Field label="Preço de atacado (R$)"><Input inputMode="decimal" value={f.wholesalePrice} onChange={set('wholesalePrice')} disabled={editing && !can('products.price')} /></Field>
        <Field label="Atacado a partir de (un. base)"><Input inputMode="decimal" value={f.wholesaleMinQty} onChange={set('wholesaleMinQty')} /></Field>
        <Field label="Estoque mínimo"><Input inputMode="decimal" value={f.minStock} onChange={set('minStock')} /></Field>
        <Field label="Estoque máximo"><Input inputMode="decimal" value={f.maxStock} onChange={set('maxStock')} /></Field>
        <Field label="Localização no depósito"><Input value={f.location} onChange={set('location')} /></Field>
        <div className="flex flex-col gap-1">
          <Field label="NCM" hint="8 dígitos (confirme com o contador)"><Input inputMode="numeric" value={f.ncm} onChange={set('ncm')} /></Field>
          {!f.ncm && (() => {
            const s = suggestNcm(f.description);
            return s && (
              <button type="button" className="text-left text-xs text-brand hover:underline" onClick={() => setF({ ...f, ncm: s.ncm })}>
                Sugestão: {formatNcm(s.ncm)} ({s.label}) — usar
              </button>
            );
          })()}
        </div>
        <label className="flex items-start gap-2 self-end pb-2 text-sm md:col-span-2"><input type="checkbox" className="mt-1" checked={!!f.tracksLots} onChange={(e) => setF({ ...f, tracksLots: e.target.checked })} /><span>Controla lote e validade<span className="block text-xs text-muted">Entradas pedem lote e validade; as vendas saem do lote que vence primeiro.</span></span></label>
        <Field label="CEST"><Input value={f.cest} onChange={set('cest')} /></Field>
        <div className="rounded-lg border border-base p-3 md:col-span-2">
          <button type="button" className="text-sm font-medium text-brand hover:underline" onClick={() => { if (!fxOpen && String(f.ncm).startsWith('2711') && !fx.isFuel) setFx(fxFrom(null, f.ncm)); setFxOpen(!fxOpen); }}>
            {fxOpen ? '▾' : '▸'} Fiscal só deste produto (gás de cozinha, CFOP ou CST diferente)
          </button>
          {fxOpen && (
            <div className="mt-3 grid gap-3 md:grid-cols-3">
              <p className="text-xs text-muted md:col-span-3">Preencha com o contador. Em branco, vale a configuração geral (Configurações › Fiscal).</p>
              <Field label="CFOP na NFC-e"><Input inputMode="numeric" placeholder="ex.: 5656" value={fx.cfopNfce} onChange={setX('cfopNfce')} /></Field>
              <Field label="CFOP na NF-e"><Input inputMode="numeric" value={fx.cfopNfe} onChange={setX('cfopNfe')} /></Field>
              <Field label="CST/CSOSN do ICMS"><Input inputMode="numeric" value={fx.icms} onChange={setX('icms')} /></Field>
              <label className="flex items-center gap-2 text-sm md:col-span-3"><input type="checkbox" checked={fx.isFuel} onChange={(e) => setFx(e.target.checked ? { ...fxFrom(null, '2711'), cfopNfce: fx.cfopNfce, cfopNfe: fx.cfopNfe, icms: fx.icms, isFuel: true } : { ...fx, isFuel: false })} /> É combustível (gás de cozinha GLP): a nota leva o grupo da ANP</label>
              {fx.isFuel && <>
                <Field label="Código ANP" hint="GLP = 210203001"><Input inputMode="numeric" value={fx.codigo} onChange={setX('codigo')} /></Field>
                <Field label="Descrição ANP"><Input value={fx.descricao} onChange={setX('descricao')} /></Field>
                <Field label="Quilos por unidade" hint="P13 = 13, P45 = 45"><Input inputMode="decimal" value={fx.kg} onChange={setX('kg')} /></Field>
                <Field label="% GLP"><Input inputMode="decimal" value={fx.glp} onChange={setX('glp')} /></Field>
                <Field label="% gás natural nacional"><Input inputMode="decimal" value={fx.gnn} onChange={setX('gnn')} /></Field>
                <Field label="% gás natural importado"><Input inputMode="decimal" value={fx.gni} onChange={setX('gni')} /></Field>
                <Field label="Valor de partida (R$)" hint="Obrigatório para GLP: peça ao contador"><Input inputMode="decimal" value={fx.partida} onChange={setX('partida')} /></Field>
              </>}
            </div>
          )}
        </div>
        {editing && <Field label="Motivo da alteração de preço" className="md:col-span-2"><Input value={f.priceChangeReason} onChange={set('priceChangeReason')} /></Field>}
      </div>

      {!editing && (
        <div className="mt-5">
          <div className="mb-2 flex items-center justify-between">
            <h3 className="text-sm font-semibold">Embalagens de compra e venda</h3>
            <Button size="sm" variant="secondary" onClick={() => setUnits([...units, { code: 'CX', name: 'Caixa', factor: '12', forSale: true, forPurchase: true }])}><Plus className="h-4 w-4" /> Embalagem</Button>
          </div>
          <p className="mb-2 text-xs text-muted">Fator = quantas unidades base cabem na embalagem. Ex.: 1 CX = 24 {f.baseUnit}. A unidade base é criada automaticamente.</p>
          {units.map((u, i) => (
            <div key={i} className="mb-2 grid grid-cols-2 items-end gap-2 md:grid-cols-7">
              <Field label="Código"><Input value={u.code} onChange={(e) => setUnits(units.map((x, j) => (j === i ? { ...x, code: e.target.value.toUpperCase() } : x)))} /></Field>
              <Field label="Nome"><Input value={u.name} onChange={(e) => setUnits(units.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} /></Field>
              <Field label={`Fator (${f.baseUnit})`}><Input inputMode="decimal" value={u.factor} onChange={(e) => setUnits(units.map((x, j) => (j === i ? { ...x, factor: e.target.value } : x)))} /></Field>
              <Field label="Preço da embalagem"><Input inputMode="decimal" placeholder="automático" value={u.salePrice ?? ''} onChange={(e) => setUnits(units.map((x, j) => (j === i ? { ...x, salePrice: e.target.value } : x)))} /></Field>
              <Field label="Código de barras"><Input value={u.barcode ?? ''} onChange={(e) => setUnits(units.map((x, j) => (j === i ? { ...x, barcode: e.target.value } : x)))} /></Field>
              <label className="flex items-center gap-2 pb-2 text-xs"><input type="checkbox" checked={u.forSale} onChange={(e) => setUnits(units.map((x, j) => (j === i ? { ...x, forSale: e.target.checked } : x)))} /> Venda <input type="checkbox" checked={u.forPurchase} onChange={(e) => setUnits(units.map((x, j) => (j === i ? { ...x, forPurchase: e.target.checked } : x)))} /> Compra</label>
              <Button variant="ghost" size="sm" onClick={() => setUnits(units.filter((_, j) => j !== i))} aria-label="Remover"><Trash2 className="h-4 w-4" /></Button>
            </div>
          ))}
        </div>
      )}
      {editing && (
        <div className="mt-5 grid gap-4 md:grid-cols-2">
          <div>
            <h3 className="mb-2 text-sm font-semibold">Embalagens</h3>
            <DataTable rows={product.units} columns={[{ key: 'code', label: 'Código' }, { key: 'name', label: 'Nome' }, { key: 'factor', label: 'Fator', align: 'right', render: (u: any) => num(u.factor) }, { key: 'salePrice', label: 'Preço', align: 'right', render: (u: any) => (u.salePrice ? brl(u.salePrice) : 'automático') }]} />
          </div>
          <div>
            <h3 className="mb-2 text-sm font-semibold">Histórico de custo e preço</h3>
            <DataTable rows={product.priceHistory ?? []} empty={<p className="text-sm text-muted">Sem alterações.</p>} columns={[
              { key: 'createdAt', label: 'Data', render: (h: any) => date(h.createdAt, true) },
              { key: 'field', label: 'Campo', render: (h: any) => ({ COST: 'Custo', SALE: 'Venda', WHOLESALE: 'Atacado' } as any)[h.field] },
              { key: 'oldValue', label: 'De', align: 'right', render: (h: any) => brl(h.oldValue) },
              { key: 'newValue', label: 'Para', align: 'right', render: (h: any) => brl(h.newValue) },
              { key: 'reason', label: 'Motivo' },
            ]} />
          </div>
        </div>
      )}
      {editing && <KitEditor productId={product.id} />}
      <ErrorBox error={save.error} />
    </Modal>
  );
}

function ImportDialog({ onClose }: { onClose: () => void }) {
  return (
    <SpreadsheetImport title="Importar produtos" endpoint="/products/import" template={{ path: '/products/import-template', name: 'modelo-produtos' }} onClose={onClose}
      columns="sku, descricao, categoria, unidade, custo, preco, estoque_minimo, codigo_barras, ncm" invalidate={['/products']} label={(r) => r.sku}
      notes="SKUs que já existem são atualizados (preços só com permissão de preço); os novos são criados. Dica: exporte em Excel, ajuste e importe a mesma planilha." />
  );
}

function BulkDialog({ ids, onClose }: { ids: string[]; onClose: () => void }) {
  const cats = useQuery({ queryKey: ['categories'], queryFn: () => api('/categories') });
  const [categoryId, setCategoryId] = useState('__keep');
  const [active, setActive] = useState('__keep');
  const [percent, setPercent] = useState('');
  const [reason, setReason] = useState('');
  const run = useAction(() => api('/products/bulk-update', { body: { ids, reason, ...(categoryId !== '__keep' ? { categoryId: categoryId || null } : {}), ...(active !== '__keep' ? { active: active === 'true' } : {}), ...(percent ? { salePriceAdjustPercent: parseDecimal(percent) } : {}) } }), { success: 'Produtos atualizados', invalidate: ['/products'], onSuccess: onClose });
  return (
    <Modal open onClose={onClose} title={`Edição em lote (${ids.length} produtos)`} footer={<><Button variant="secondary" onClick={onClose}>Cancelar</Button><Button loading={run.isPending} disabled={reason.length < 3} onClick={() => run.mutate(undefined)}>Aplicar</Button></>}>
      <div className="grid gap-3">
        <Field label="Categoria"><Select value={categoryId} onChange={(e) => setCategoryId(e.target.value)}><option value="__keep">Manter</option><option value="">Sem categoria</option>{cats.data?.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
        <Field label="Status"><Select value={active} onChange={(e) => setActive(e.target.value)}><option value="__keep">Manter</option><option value="true">Ativar</option><option value="false">Desativar</option></Select></Field>
        <Field label="Reajuste do preço de venda (%)" hint="Ex.: 5 para +5%, -3 para -3%. Fica no histórico."><Input value={percent} onChange={(e) => setPercent(e.target.value)} /></Field>
        <Field label="Motivo *"><Input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}

function CategoriesDialog({ onClose }: { onClose: () => void }) {
  const cats = useQuery({ queryKey: ['categories'], queryFn: () => api('/categories') });
  const [name, setName] = useState('');
  const add = useAction(() => api('/categories', { body: { name } }), { success: 'Categoria criada', invalidate: ['categories'], onSuccess: () => setName('') });
  const del = useAction((id: string) => api(`/categories/${id}`, { method: 'DELETE' }), { success: 'Categoria removida', invalidate: ['categories'] });
  return (
    <Modal open onClose={onClose} title="Categorias personalizadas">
      <div className="mb-3 flex gap-2"><Input placeholder="Nova categoria" value={name} onChange={(e) => setName(e.target.value)} /><Button disabled={name.length < 2} loading={add.isPending} onClick={() => add.mutate(undefined)}>Adicionar</Button></div>
      <DataTable rows={cats.data ?? []} columns={[{ key: 'name', label: 'Nome' }, { key: 'n', label: 'Produtos', align: 'right', render: (c: any) => c._count.products }, { key: 'a', label: '', align: 'right', render: (c: any) => <Button size="sm" variant="ghost" disabled={c._count.products > 0} onClick={() => del.mutate(c.id)} aria-label="Excluir"><Trash2 className="h-4 w-4" /></Button> }]} />
    </Modal>
  );
}

function ProductsInner() {
  const can = usePerm();
  const toast = useToast();
  const params = useSearchParams();
  const [categoryId, setCategoryId] = useState('');
  const [active, setActive] = useState('true');
  const list = useList('/products', { categoryId, active });
  const cats = useQuery({ queryKey: ['categories'], queryFn: () => api('/categories') });
  const [editing, setEditing] = useState<any>(null);
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState(false);
  const [catsOpen, setCatsOpen] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [bulk, setBulk] = useState(false);
  const [toDelete, setToDelete] = useState<any>(null);
  const del = useAction((id: string) => api(`/products/${id}`, { method: 'DELETE' }), { success: 'Produto excluído', invalidate: ['/products'], onSuccess: () => setToDelete(null) });

  async function openEdit(id: string) {
    try { setEditing(await api(`/products/${id}`)); } catch (e) { toast.error(e); }
  }
  useEffect(() => { const id = params.get('id'); if (id) openEdit(id); }, [params]); // eslint-disable-line

  return (
    <div>
      <PageHeader title="Produtos" description="Cadastro, embalagens, preços e informações fiscais."
        actions={<>
          <ExportButtons path="/products/export" name="produtos" />
          {can('products.manage') && <Button variant="secondary" onClick={() => setCatsOpen(true)}>Categorias</Button>}
          {can('products.manage') && <Button variant="secondary" onClick={() => setImporting(true)}><Upload className="h-4 w-4" /> Importar</Button>}
          {can('products.manage') && <Button onClick={() => setCreating(true)}><Plus className="h-4 w-4" /> Novo produto</Button>}
        </>} />
      <Card>
        <div className="mb-3 flex flex-wrap gap-2">
          <Input className="max-w-sm" placeholder="Buscar por nome, SKU, marca ou código de barras" value={list.q} onChange={(e) => list.setQ(e.target.value)} />
          <Select className="max-w-48" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}><option value="">Todas categorias</option>{cats.data?.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
          <Select className="max-w-36" value={active} onChange={(e) => setActive(e.target.value)}><option value="true">Ativos</option><option value="false">Inativos</option><option value="all">Todos</option></Select>
          {!!selected.length && can('products.manage') && <Button variant="secondary" onClick={() => setBulk(true)}>Editar {selected.length} selecionado(s)</Button>}
        </div>
        <ErrorBox error={list.error} />
        {list.isLoading ? <Spinner /> : (
          <DataTable rows={list.data?.items ?? []} onRowClick={(r) => openEdit(r.id)}
            empty={<Empty title="Nenhum produto cadastrado" description="Cadastre manualmente ou importe um CSV." action={can('products.manage') && <Button onClick={() => setCreating(true)}>Cadastrar produto</Button>} />}
            columns={[
              { key: 'sel', label: '', render: (r: any) => <input type="checkbox" checked={selected.includes(r.id)} onClick={(e) => e.stopPropagation()} onChange={(e) => setSelected(e.target.checked ? [...selected, r.id] : selected.filter((x) => x !== r.id))} aria-label="Selecionar" /> },
              { key: 'sku', label: 'SKU' },
              { key: 'description', label: 'Descrição', render: (r: any) => <div className="flex items-center gap-2">{r.imageUrl ? <img src={r.imageUrl} alt="" loading="lazy" className="h-9 w-9 shrink-0 rounded-md object-cover" /> : <span className="h-9 w-9 shrink-0 rounded-md bg-surface-2" />}<div><p>{r.description}</p><p className="text-xs text-muted">{r.units.map((u: any) => `${u.code}${Number(u.factor) !== 1 ? `×${num(u.factor)}` : ''}`).join(' · ')}</p></div></div> },
              { key: 'category', label: 'Categoria', render: (r: any) => r.category?.name ?? '—' },
              { key: 'costPrice', label: 'Custo', align: 'right', render: (r: any) => brl(r.costPrice) },
              { key: 'salePrice', label: 'Venda', align: 'right', render: (r: any) => brl(r.salePrice) },
              { key: 'marginPercent', label: 'Margem', align: 'right', render: (r: any) => pct(r.marginPercent) },
              { key: 'stock', label: 'Estoque', align: 'right', render: (r: any) => <span className={Number(r.stock) < Number(r.minStock) ? 'font-medium text-danger' : ''}>{num(r.stock)} {r.baseUnit}</span> },
              { key: 'active', label: 'Status', render: (r: any) => (r.active ? <Badge tone="green">Ativo</Badge> : <Badge>Inativo</Badge>) },
              { key: 'act', label: '', align: 'right', render: (r: any) => can('products.manage') && (
                <div className="flex justify-end gap-1" onClick={(e) => e.stopPropagation()}>
                  <Button size="sm" variant="ghost" onClick={() => openEdit(r.id)} aria-label="Editar"><Pencil className="h-4 w-4" /></Button>
                  <Button size="sm" variant="ghost" onClick={() => setToDelete(r)} aria-label="Excluir"><Trash2 className="h-4 w-4" /></Button>
                </div>
              ) },
            ]} />
        )}
        {list.data && <Pagination page={list.page} pageSize={list.pageSize} total={list.data.total} onPage={list.setPage} />}
      </Card>
      {(creating || editing) && <ProductForm product={editing ?? undefined} onClose={() => { setCreating(false); setEditing(null); }} />}
      {importing && <ImportDialog onClose={() => setImporting(false)} />}
      {catsOpen && <CategoriesDialog onClose={() => setCatsOpen(false)} />}
      {bulk && <BulkDialog ids={selected} onClose={() => { setBulk(false); setSelected([]); }} />}
      <ConfirmDialog open={!!toDelete} danger title="Excluir produto" confirmLabel="Excluir" loading={del.isPending} onClose={() => setToDelete(null)} onConfirm={() => del.mutate(toDelete.id)}
        message={<>Excluir <b>{toDelete?.description}</b>? Produtos com movimentações não podem ser excluídos — nesse caso, desative-os.</>} />
    </div>
  );
}

export default function ProductsPage() {
  return <Suspense><ProductsInner /></Suspense>;
}
