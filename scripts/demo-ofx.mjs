// Gera um extrato OFX de DEMONSTRAÇÃO para a conta "Banco principal" da empresa demo,
// a partir dos movimentos reais do sistema + uma tarifa e um crédito desconhecido.
// Uso: node scripts/demo-ofx.mjs  → docs/exemplos/extrato-demo.ofx
import { mkdirSync, writeFileSync } from 'node:fs';

const API = process.env.API_URL ?? 'http://localhost:3333';
async function call(token, path, body) {
  const res = await fetch(`${API}/api${path}`, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', 'x-client': 'api', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json();
  if (!res.ok) throw new Error(`${path}: ${JSON.stringify(data)}`);
  return data;
}
const { token } = await call(null, '/auth/login', { email: 'proprietario@demo.distribuiflow.local', password: 'Demo12345' });
const bank = (await call(token, '/finance/accounts')).find((a) => a.name === 'Banco principal');
const movs = (await call(token, `/finance/accounts/${bank.id}/movements`)).items;
const d = (iso) => {
  const x = new Date(new Date(iso).getTime() - 3 * 3600_000);
  return x.toISOString().slice(0, 19).replace(/[-:T]/g, '') + '[-3:BRT]';
};
const today = new Date().toISOString();
const lines = [
  ...movs.map((m, i) => ({ fit: `DEMO${i + 1}`, date: d(m.occurredAt), amount: Number(m.amount).toFixed(2).replace('.', ','), memo: Number(m.amount) > 0 ? 'PIX RECEBIDO' : 'PAGAMENTO' })),
  { fit: 'DEMO-TAR', date: d(today), amount: '-24,90', memo: 'TARIFA PACOTE DE SERVICOS' },
  { fit: 'DEMO-TED', date: d(today), amount: '150,00', memo: 'TED RECEBIDA - DEPOSITANTE NAO IDENTIFICADO' },
];
const total = lines.reduce((a, l) => a + Number(l.amount.replace(',', '.')), 0).toFixed(2);
const ofx = `OFXHEADER:100
DATA:OFXSGML
VERSION:102
ENCODING:USASCII
CHARSET:1252

<OFX>
<BANKMSGSRSV1><STMTTRNRS><TRNUID>1<STMTRS><CURDEF>BRL
<BANKACCTFROM><BANKID>0001<ACCTID>99999-9<ACCTTYPE>CHECKING</BANKACCTFROM>
<BANKTRANLIST><DTSTART>${d(new Date(Date.now() - 7 * 86400_000).toISOString())}<DTEND>${d(today)}
${lines.map((l) => `<STMTTRN>\n<TRNTYPE>${l.amount.startsWith('-') ? 'DEBIT' : 'CREDIT'}\n<DTPOSTED>${l.date}\n<TRNAMT>${l.amount}\n<FITID>${l.fit}\n<MEMO>${l.memo}\n</STMTTRN>`).join('\n')}
</BANKTRANLIST>
<LEDGERBAL><BALAMT>${total}<DTASOF>${d(today)}</LEDGERBAL>
</STMTRS></STMTTRNRS></BANKMSGSRSV1>
</OFX>
`;
mkdirSync('docs/exemplos', { recursive: true });
writeFileSync('docs/exemplos/extrato-demo.ofx', ofx, 'latin1');
console.log(`docs/exemplos/extrato-demo.ofx gerado com ${lines.length} lançamentos (saldo ${total}).`);
