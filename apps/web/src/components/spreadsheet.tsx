'use client';
import { Download, FileSpreadsheet, Upload } from 'lucide-react';
import { useState } from 'react';
import { api, download } from '@/lib/api';
import { useAction } from '@/lib/hooks';
import { Button, ErrorBox, Modal, useToast } from './ui';

function toBase64(file: File): Promise<string> {
  return new Promise((ok, fail) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result).split(',')[1] ?? '');
    r.onerror = () => fail(new Error('Não foi possível ler o arquivo'));
    r.readAsDataURL(file);
  });
}

/** Botões "Excel" e "CSV" para baixar uma exportação. */
export function ExportButtons({ path, name, query, label = 'Exportar' }: { path: string; name: string; query?: Record<string, any>; label?: string }) {
  const toast = useToast();
  return (
    <span className="inline-flex gap-1">
      <Button variant="secondary" onClick={() => download(path, { ...query, format: 'xlsx' }, `${name}.xlsx`).catch(toast.error)}><FileSpreadsheet className="h-4 w-4" /> {label} Excel</Button>
      <Button variant="ghost" onClick={() => download(path, { ...query, format: 'csv' }, `${name}.csv`).catch(toast.error)} title="Baixar em CSV"><Download className="h-4 w-4" /> CSV</Button>
    </span>
  );
}

/** Importação de planilha .xlsx ou .csv, com modelo para baixar e resultado linha a linha. */
export function SpreadsheetImport({ title, endpoint, template, columns, notes, invalidate, label, onClose }: {
  title: string; endpoint: string; template: { path: string; name: string }; columns: string; notes?: string;
  invalidate: string[]; label: (r: any) => string; onClose: () => void;
}) {
  const toast = useToast();
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<any>();
  const imp = useAction(async () => api(endpoint, { body: { file: await toBase64(file!), fileName: file!.name } }), { success: 'Importação processada', invalidate, onSuccess: setResult });
  const count = (s: string) => result?.results.filter((r: any) => r.status === s).length ?? 0;
  return (
    <Modal open onClose={onClose} title={title} size="lg" footer={<>
      <Button variant="secondary" onClick={onClose}>Fechar</Button>
      <Button loading={imp.isPending} disabled={!file} onClick={() => { setResult(undefined); imp.mutate(undefined); }}><Upload className="h-4 w-4" /> Importar</Button>
    </>}>
      <div className="space-y-3 text-sm">
        <p className="text-muted">Planilha do Excel (.xlsx) ou CSV. A primeira linha deve ter os nomes das colunas: <code className="text-xs">{columns}</code>. {notes}</p>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-muted">Modelo:</span>
          <Button size="sm" variant="secondary" onClick={() => download(template.path, { format: 'xlsx' }, `${template.name}.xlsx`).catch(toast.error)}><FileSpreadsheet className="h-4 w-4" /> Excel</Button>
          <Button size="sm" variant="ghost" onClick={() => download(template.path, { format: 'csv' }, `${template.name}.csv`).catch(toast.error)}>CSV</Button>
        </div>
        <label className="flex cursor-pointer items-center gap-3 rounded-lg border border-dashed border-base p-4 hover:bg-surface-2">
          <Upload className="h-5 w-5 text-muted" />
          <span className="flex-1">{file ? <><b>{file.name}</b> <span className="text-muted">({Math.ceil(file.size / 1024)} KB)</span></> : 'Escolher arquivo .xlsx ou .csv…'}</span>
          <input type="file" className="hidden" accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv" onChange={(e) => { setFile(e.target.files?.[0] ?? null); setResult(undefined); }} />
        </label>
        <ErrorBox error={imp.error} />
        {result && (
          <div>
            <p><b>{count('created')}</b> criados · <b>{count('updated')}</b> atualizados · <b className={count('error') ? 'text-danger' : ''}>{count('error')}</b> com erro (de {result.total} linhas)</p>
            {count('error') > 0 && (
              <ul className="mt-2 max-h-48 space-y-0.5 overflow-y-auto text-xs text-danger">
                {result.results.filter((r: any) => r.status === 'error').map((r: any) => <li key={r.line}>Linha {r.line}{label(r) ? ` (${label(r)})` : ''}: {r.message}</li>)}
              </ul>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
