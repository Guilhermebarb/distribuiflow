/** Abre o termo numa janela própria e chama a impressão (folha A4). */
export function printTerm(t: { title: string; text: string }) {
  const w = window.open('', '_blank', 'width=800,height=900');
  if (!w) return;
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(t.title)}</title><style>body{font:13px/1.6 Georgia,serif;margin:40px;white-space:pre-wrap;color:#111}h1{font-size:16px;text-align:center}</style></head><body>${esc(t.text).replace(/^(.*)\n/, '<h1>$1</h1>')}</body></html>`);
  w.document.close();
  w.focus();
  setTimeout(() => w.print(), 300);
}

