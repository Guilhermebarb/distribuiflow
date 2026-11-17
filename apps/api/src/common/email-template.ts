/**
 * Moldura HTML dos e-mails do DistribuiFlow, aplicada automaticamente a TODOS os envios
 * (o texto puro continua indo junto, para leitores que não mostram HTML).
 *  - layout em tabela de 600 px (o que funciona no Gmail, Outlook e apps de celular — ver caniemail.com);
 *  - estilos inline, sem CSS externo, sem script;
 *  - o primeiro link vira botão; todos os links continuam clicáveis e visíveis como texto;
 *  - todo o conteúdo é escapado (nada de HTML vindo de dados do usuário).
 */
const BRAND = '#2563EB';
const NAVY = '#0F172A';
const SITE = 'https://distribuiflow.tech';
const LOGO = `${SITE}/marca/distribuiflow-logo-branco.png`;
const SUPPORT_WHATSAPP = 'https://wa.me/5561993652073';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const URL_RE = /https?:\/\/[^\s<>"')]+[^\s<>"').,;:!?]/g;

/** Texto do botão conforme o destino do link. */
export function buttonLabel(url: string) {
  if (/redefinir-senha|reset/i.test(url)) return 'Criar nova senha';
  if (/asaas\.com|\/i\/|fatura|invoice/i.test(url)) return 'Ver e pagar a fatura';
  if (/\/plataforma/.test(url)) return 'Abrir o painel da plataforma';
  if (/\/desenvolvedores/.test(url)) return 'Ver as instruções';
  if (/wa\.me/.test(url)) return 'Falar no WhatsApp';
  if (/distribuiflow\.tech/.test(url)) return 'Abrir o DistribuiFlow';
  return 'Abrir o link';
}

const linkify = (escaped: string) => escaped.replace(URL_RE, (u) => `<a href="${u}" style="color:${BRAND};word-break:break-all">${u}</a>`);

export function renderEmailHtml(subject: string, body: string) {
  const text = String(body ?? '').replace(/\r\n/g, '\n').trim();
  const firstUrl = text.match(URL_RE)?.[0] ?? null;
  const preheader = esc(text.replace(URL_RE, '').replace(/\s+/g, ' ').trim().slice(0, 110));
  const raw = String(subject ?? '').replace(/^DistribuiFlow\s*[—-]\s*/i, '');
  const title = esc(raw.charAt(0).toUpperCase() + raw.slice(1));
  let buttonPlaced = false;
  const paragraphs = text.split(/\n{2,}/).map((p) => {
    const html = `<p style="margin:0 0 16px;font-size:16px;line-height:1.6;color:#334155">${linkify(esc(p)).replace(/\n/g, '<br>')}</p>`;
    if (!buttonPlaced && firstUrl && p.includes(firstUrl)) {
      buttonPlaced = true;
      return `${html}<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 24px"><tr><td style="border-radius:10px;background:${BRAND}">`
        + `<a href="${firstUrl}" style="display:inline-block;padding:14px 26px;font-size:16px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:10px">${esc(buttonLabel(firstUrl))}</a>`
        + `</td></tr></table>`;
    }
    return html;
  }).join('');

  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${title}</title></head>
<body style="margin:0;padding:0;background:#F1F5F9;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${preheader}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F1F5F9;padding:24px 12px"><tr><td align="center">
  <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #E2E8F0">
    <tr><td style="background:${NAVY};padding:22px 28px">
      <img src="${LOGO}" alt="DistribuiFlow" width="170" style="display:block;border:0;max-width:170px;height:auto;color:#ffffff;font-size:20px;font-weight:700">
    </td></tr>
    <tr><td style="height:4px;background:${BRAND};line-height:4px;font-size:0">&nbsp;</td></tr>
    <tr><td style="padding:32px 28px 12px">
      <h1 style="margin:0 0 20px;font-size:22px;line-height:1.3;color:${NAVY}">${title}</h1>
      ${paragraphs}
    </td></tr>
    <tr><td style="padding:18px 28px 26px;border-top:1px solid #E2E8F0;font-size:13px;line-height:1.6;color:#64748B">
      <strong style="color:${NAVY}">DistribuiFlow</strong> · gestão para depósitos e distribuidoras de bebidas<br>
      Precisa de ajuda? <a href="mailto:suporte@distribuiflow.tech" style="color:${BRAND}">suporte@distribuiflow.tech</a> · <a href="${SUPPORT_WHATSAPP}" style="color:${BRAND}">WhatsApp (61) 99365-2073</a><br>
      <a href="${SITE}" style="color:#64748B">distribuiflow.tech</a>
    </td></tr>
  </table>
  <p style="margin:16px 0 0;font-size:12px;color:#94A3B8">Este é um e-mail automático do DistribuiFlow.</p>
</td></tr></table>
</body></html>`;
}
