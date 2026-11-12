import { createHash } from 'node:crypto';

export interface OfxTransaction {
  fitId: string;
  postedAt: Date;
  amount: string; // decimal com ponto, 2 casas
  description: string;
  trnType: string | null;
}

export interface OfxStatement {
  bankId: string | null;
  accountId: string | null;
  currency: string | null;
  periodStart: Date | null;
  periodEnd: Date | null;
  ledgerBalance: string | null;
  ledgerBalanceAt: Date | null;
  transactions: OfxTransaction[];
}

export class OfxParseError extends Error {}

/** Valor de uma tag folha (OFX 1.x SGML não fecha tags folha; 2.x XML fecha). */
function tag(block: string, name: string): string | null {
  const m = block.match(new RegExp(`<${name}>([^<\\r\\n]*)`, 'i'));
  const v = m?.[1]?.trim();
  return v ? decodeEntities(v) : null;
}

function decodeEntities(s: string) {
  return s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'");
}

/** Converte data OFX (AAAAMMDD[HHMMSS[.XXX]][[-3:BRT]]) em Date. Sem fuso, assume -03:00 (Brasília). */
export function parseOfxDate(v: string | null, opts: { endOfDay?: boolean } = {}): Date | null {
  if (!v) return null;
  const m = v.match(/^(\d{4})(\d{2})(\d{2})(?:(\d{2})(\d{2})(\d{2})?)?(?:\.\d+)?(?:\[([+-]?\d+(?:\.\d+)?)(?::[^\]]*)?\])?/);
  if (!m) return null;
  const [, y, mo, d, hh, mi, ss, tz] = m;
  const hasTime = hh !== undefined;
  const offsetHours = tz !== undefined ? Number(tz) : -3;
  const sign = offsetHours < 0 ? '-' : '+';
  const abs = Math.abs(offsetHours);
  const off = `${sign}${String(Math.floor(abs)).padStart(2, '0')}:${String(Math.round((abs % 1) * 60)).padStart(2, '0')}`;
  // Sem horário: meio-dia evita que o dia "mude" na conversão de fuso. Para saldo/fim de período,
  // "do dia X" significa o fim do dia X (senão movimentos da tarde ficam fora da conferência).
  const time = hasTime ? `${hh}:${mi}:${ss ?? '00'}` : opts.endOfDay ? '23:59:59' : '12:00:00';
  const date = new Date(`${y}-${mo}-${d}T${time}${off}`);
  return Number.isNaN(date.getTime()) ? null : date;
}

function parseAmount(v: string | null): string | null {
  if (!v) return null;
  let s = v.trim().replace(/\s/g, '');
  // Bancos brasileiros às vezes usam vírgula decimal ("-35,90") ou milhar ("1.234,56").
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  if (!/^[+-]?\d+(\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  return (Math.round(n * 100) / 100).toFixed(2);
}

/** Interpreta um extrato OFX 1.x (SGML) ou 2.x (XML). */
export function parseOfx(content: string): OfxStatement {
  if (!/<OFX>/i.test(content)) throw new OfxParseError('Arquivo não parece ser OFX (tag <OFX> ausente)');
  const body = content.slice(content.search(/<OFX>/i));
  const stmt = body.match(/<STMTRS>([\s\S]*?)(<\/STMTRS>|$)/i)?.[1] ?? body.match(/<CCSTMTRS>([\s\S]*?)(<\/CCSTMTRS>|$)/i)?.[1] ?? body;
  const tranList = stmt.match(/<BANKTRANLIST>([\s\S]*?)(<\/BANKTRANLIST>|$)/i)?.[1] ?? stmt;
  const blocks = tranList.split(/<STMTTRN>/i).slice(1).map((b) => b.split(/<\/STMTTRN>/i)[0]);
  const ledger = stmt.match(/<LEDGERBAL>([\s\S]*?)(<\/LEDGERBAL>|<AVAILBAL>|$)/i)?.[1] ?? '';

  const seen = new Map<string, number>();
  const transactions: OfxTransaction[] = [];
  blocks.forEach((b, i) => {
    const postedAt = parseOfxDate(tag(b, 'DTPOSTED'));
    const amount = parseAmount(tag(b, 'TRNAMT'));
    if (!postedAt || amount === null) throw new OfxParseError(`Lançamento ${i + 1} com data ou valor inválido`);
    const description = [tag(b, 'NAME'), tag(b, 'MEMO')].filter(Boolean).join(' — ') || tag(b, 'TRNTYPE') || 'Lançamento';
    let fitId = tag(b, 'FITID') ?? createHash('sha1').update(`${postedAt.toISOString()}|${amount}|${description}|${i}`).digest('hex').slice(0, 20);
    // Alguns bancos repetem FITID dentro do mesmo arquivo; torna único preservando a origem.
    const n = seen.get(fitId) ?? 0;
    seen.set(fitId, n + 1);
    if (n > 0) fitId = `${fitId}#${n}`;
    transactions.push({ fitId: fitId.slice(0, 120), postedAt, amount, description: description.slice(0, 300), trnType: tag(b, 'TRNTYPE') });
  });

  return {
    bankId: tag(stmt, 'BANKID'),
    accountId: tag(stmt, 'ACCTID'),
    currency: tag(stmt, 'CURDEF'),
    periodStart: parseOfxDate(tag(tranList, 'DTSTART')),
    periodEnd: parseOfxDate(tag(tranList, 'DTEND'), { endOfDay: true }),
    ledgerBalance: parseAmount(tag(ledger, 'BALAMT')),
    ledgerBalanceAt: parseOfxDate(tag(ledger, 'DTASOF'), { endOfDay: true }),
    transactions,
  };
}
