'use client';
import { ImagePlus, Package, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { api } from '@/lib/api';
import { Button, useToast } from './ui';

const MAX_SIDE = 1000;

/** Reduz a foto no navegador (até 1000 px, WebP ou JPEG) antes de enviar — fotos de celular ficam leves. */
export async function shrinkImage(file: File): Promise<string> {
  if (!/^image\/(jpeg|png|webp|heic|heif)$/i.test(file.type) && !/\.(jpe?g|png|webp)$/i.test(file.name)) throw new Error('Escolha uma imagem JPEG, PNG ou WebP');
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((ok, fail) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => fail(new Error('Não foi possível abrir a imagem')); i.src = url; });
    const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#ffffff'; // PNG transparente vira fundo branco no JPEG
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    let data = canvas.toDataURL('image/webp', 0.85);
    if (!data.startsWith('data:image/webp')) data = canvas.toDataURL('image/jpeg', 0.85); // navegador sem WebP
    return data;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Foto do produto. Com produto já salvo, envia na hora; no cadastro novo, guarda a foto
 * (onPending) para enviar logo depois de salvar.
 */
export function ProductPhoto({ productId, imageUrl, onChange, onPending, disabled }: {
  productId?: string; imageUrl?: string | null; onChange?: (url: string | null) => void; onPending?: (data: string | null) => void; disabled?: boolean;
}) {
  const toast = useToast();
  const [preview, setPreview] = useState<string | null>(imageUrl || null);
  const [busy, setBusy] = useState(false);
  async function pick(file?: File) {
    if (!file) return;
    setBusy(true);
    try {
      const data = await shrinkImage(file);
      if (productId) {
        const r = await api(`/products/${productId}/image`, { body: { data } });
        setPreview(r.imageUrl); onChange?.(r.imageUrl);
        toast.success('Foto atualizada');
      } else {
        setPreview(data); onPending?.(data);
      }
    } catch (e) { toast.error(e); } finally { setBusy(false); }
  }
  async function remove() {
    if (productId) {
      try { await api(`/products/${productId}/image`, { method: 'DELETE' }); onChange?.(null); } catch (e) { return toast.error(e); }
    } else onPending?.(null);
    setPreview(null);
  }
  return (
    <div className="flex items-center gap-3">
      <div className="flex h-24 w-24 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-base bg-surface-2">
        {preview ? <img src={preview} alt="Foto do produto" className="h-full w-full object-cover" /> : <Package className="h-8 w-8 text-muted" />}
      </div>
      <div className="space-y-1.5">
        <label className={`inline-flex ${disabled || busy ? 'pointer-events-none opacity-60' : 'cursor-pointer'}`}>
          <span className="inline-flex items-center gap-2 rounded-lg border border-base px-3 py-1.5 text-sm hover:bg-surface-2"><ImagePlus className="h-4 w-4" /> {busy ? 'Enviando…' : preview ? 'Trocar foto' : 'Adicionar foto'}</span>
          <input type="file" accept="image/jpeg,image/png,image/webp" capture="environment" className="hidden" disabled={disabled || busy} onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }} />
        </label>
        {preview && !disabled && <Button size="sm" variant="ghost" onClick={remove}><Trash2 className="h-4 w-4" /> Remover</Button>}
        <p className="text-xs text-muted">JPEG, PNG ou WebP. A foto é reduzida antes de enviar.</p>
      </div>
    </div>
  );
}
