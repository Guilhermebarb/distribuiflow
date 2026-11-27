import type { Metadata } from 'next';
import Link from 'next/link';
import { PERMISSIONS, API_KEY_SCOPES, WEBHOOK_EVENTS } from '@distribuiflow/shared';
import { Logo } from '@/components/logo';
import { SiteBeacon } from '@/components/site/beacon';
import { SUPPORT_WHATSAPP_LABEL, whatsappSupport } from '@/lib/site';

export const metadata: Metadata = {
  title: 'API para desenvolvedores',
  description: 'Como integrar loja virtual, ERP ou automações ao DistribuiFlow: chaves de acesso, endpoints e webhooks assinados.',
};

const BASE = 'https://app.distribuiflow.tech/api';

const ROUTES: [string, string, string, string][] = [
  ['GET', '/products?search=&page=1&pageSize=50', 'Produtos, com preços, embalagens e códigos de barras', 'products.view'],
  ['GET', '/products/lookup?code={ean}', 'Produto pelo código de barras ou SKU', 'products.view'],
  ['POST / PATCH', '/products  ·  /products/{id}', 'Cadastrar e alterar produtos', 'products.manage'],
  ['GET', '/stock/balances', 'Saldo de estoque por produto e depósito', 'stock.view'],
  ['GET / POST / PATCH', '/customers  ·  /customers/{id}', 'Clientes', 'customers.view / customers.manage'],
  ['GET', '/orders  ·  /orders/{id}', 'Pedidos', 'orders.view'],
  ['POST', '/orders', 'Criar pedido', 'orders.manage'],
  ['POST', '/orders/{id}/status', 'Mudar situação: CONFIRMED, PREPARING, OUT_FOR_DELIVERY', 'orders.manage'],
  ['POST', '/orders/{id}/cancel', 'Cancelar pedido ({ "reason": "…" })', 'orders.manage'],
  ['GET', '/sales  ·  /sales/{id}', 'Vendas concluídas', 'sales.view'],
];

const ORDER = `POST ${BASE}/orders
Authorization: Bearer dfk_…
Content-Type: application/json

{
  "channel": "ONLINE_LINK",
  "externalRef": "PEDIDO-1234",
  "idempotencyKey": "loja-pedido-1234",
  "customerName": "Maria Souza",
  "customerPhone": "11999990000",
  "deliveryType": "DELIVERY",
  "address": { "street": "Rua A", "addressNumber": "10", "district": "Centro", "city": "São Paulo", "state": "SP", "zipCode": "01000000" },
  "items": [{ "productId": "…", "unitCode": "UN", "quantity": "6" }],
  "paymentMethod": "PIX",
  "notes": "Entregar após as 18h"
}`;

const EVENT = `POST https://seu-sistema.com.br/webhooks/distribuiflow
X-DistribuiFlow-Event: order.created
X-DistribuiFlow-Delivery: evt_8f1c…
X-DistribuiFlow-Signature: t=1763100000,v1=5d41402abc4b2a76…

{
  "id": "evt_8f1c…",
  "type": "order.created",
  "createdAt": "2026-11-14T15:20:00.000Z",
  "data": { "object": "order", "id": "cm3…", "number": 1234, "channel": "ONLINE_LINK", "total": "89.90" }
}`;

const VERIFY = `// Node.js (Express): use o corpo BRUTO, antes de converter para JSON
const crypto = require('crypto');

function avisoValido(corpoBruto, cabecalho, codigoDeSeguranca) {
  const [, t, assinatura] = /^t=(\\d+),v1=([a-f0-9]{64})$/.exec(cabecalho || '') || [];
  if (!t || Math.abs(Date.now() / 1000 - Number(t)) > 300) return false; // tolerância de 5 min
  const esperado = crypto.createHmac('sha256', codigoDeSeguranca).update(t + '.' + corpoBruto).digest('hex');
  return crypto.timingSafeEqual(Buffer.from(esperado), Buffer.from(assinatura));
}`;

function Code({ children }: { children: string }) {
  return <pre className="overflow-x-auto rounded-lg border border-base bg-surface-2 p-3 text-xs leading-relaxed">{children}</pre>;
}
const C = ({ children }: { children: React.ReactNode }) => <code className="rounded bg-surface-2 px-1 text-[0.85em]">{children}</code>;

export default function Page() {
  return (
    <div className="min-h-screen bg-surface">
      <SiteBeacon />
      <header className="border-b border-base">
        <div className="mx-auto flex max-w-4xl items-center justify-between gap-3 px-4 py-3">
          <Link href="/"><Logo /></Link>
          <span className="text-sm text-muted">API para desenvolvedores</span>
        </div>
      </header>
      <main className="mx-auto max-w-4xl space-y-8 px-4 py-8 leading-relaxed">
        <section>
          <h1 className="text-2xl font-semibold">Integração com o DistribuiFlow</h1>
          <p className="mt-2 text-muted">API REST em JSON para ligar loja virtual, ERP, BI ou automações ao DistribuiFlow, mais avisos em tempo real (webhooks). Disponível nos planos Pro e Business.</p>
        </section>

        <section className="space-y-2">
          <h2 className="text-lg font-semibold">1. Autenticação</h2>
          <p>O proprietário da empresa pede a liberação e, depois de liberado pela nossa equipe, cria a chave em <b>Configurações › Conectar sistemas</b>, escolhendo o que ela pode fazer. Envie em todas as requisições:</p>
          <Code>{`Authorization: Bearer dfk_…`}</Code>
          <p className="text-sm text-muted">Endereço base: <C>{BASE}</C>. Limite de 300 requisições por minuto. A chave age em nome da pessoa que a criou e só acessa os dados daquela empresa.</p>
          <Code>{`curl -H "Authorization: Bearer dfk_…" "${BASE}/products?pageSize=10"`}</Code>
          <div className="flex flex-wrap items-center gap-3 rounded-lg border border-base bg-surface-2 p-3">
            <a href="/site/distribuiflow-api.postman_collection.json" download className="rounded-lg bg-brand px-4 py-2 text-sm font-medium text-white hover:bg-brand-dark">Baixar a coleção pronta da API</a>
            <p className="flex-1 text-sm text-muted">Funciona no Postman, Insomnia e Thunder Client: importe o arquivo, cole a sua chave na variável <C>apiKey</C> e teste os endpoints sem escrever código.</p>
          </div>
        </section>

        <section className="space-y-2">
          <h2 className="text-lg font-semibold">2. Principais endpoints</h2>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs text-muted"><tr><th className="py-1 pr-3">Método</th><th className="py-1 pr-3">Caminho</th><th className="py-1 pr-3">Para quê</th><th className="py-1">Permissão da chave</th></tr></thead>
              <tbody>
                {ROUTES.map(([m, p, d, s]) => (
                  <tr key={p + m} className="border-t border-base align-top">
                    <td className="py-2 pr-3"><C>{m}</C></td><td className="py-2 pr-3"><C>{p}</C></td><td className="py-2 pr-3">{d}</td><td className="py-2 text-xs text-muted">{s}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-sm text-muted">Listas são paginadas (<C>page</C>, <C>pageSize</C>) e devolvem <C>{'{ items, total }'}</C>. Valores em dinheiro e quantidades vêm como texto decimal (ex.: <C>"89.90"</C>). Erros trazem <C>code</C> e <C>message</C> (401 chave inválida, 403 sem permissão, 422 regra de negócio).</p>
        </section>

        <section className="space-y-2">
          <h2 className="text-lg font-semibold">3. Criar um pedido (ex.: loja virtual)</h2>
          <Code>{ORDER}</Code>
          <p className="text-sm text-muted">Use <C>idempotencyKey</C> única por pedido: se a requisição for repetida, o pedido não é duplicado. <C>channel</C>: ONLINE_LINK, WHATSAPP, PHONE, OTHER… <C>paymentMethod</C>: CASH, PIX, DEBIT_CARD, CREDIT_CARD, BANK_TRANSFER, ON_ACCOUNT ou PAID_IN_APP. O <C>productId</C> vem de <C>GET /products</C>.</p>
        </section>

        <section className="space-y-2">
          <h2 className="text-lg font-semibold">4. Webhooks (avisos em tempo real)</h2>
          <p>O cliente cadastra o seu endereço <C>https://</C> e escolhe os avisos. Cada aviso é um POST em JSON com o tipo e o id do objeto; busque os detalhes pela API.</p>
          <Code>{EVENT}</Code>
          <ul className="list-disc space-y-1 pl-5 text-sm">
            <li>Responda com HTTP 2xx em até 10 segundos (processe depois, numa fila).</li>
            <li>Sem 2xx, tentamos de novo em 1 min, 5 min, 30 min, 2 h, 6 h, 12 h e 24 h. Após 50 falhas seguidas o endereço é desligado.</li>
            <li>O mesmo aviso pode chegar mais de uma vez: use o <C>id</C> para não processar em dobro. A ordem não é garantida entre endereços.</li>
            <li>Confira a assinatura com o <b>código de segurança</b> que o cliente recebe ao cadastrar o endereço:</li>
          </ul>
          <Code>{VERIFY}</Code>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs text-muted"><tr><th className="py-1 pr-3">Tipo</th><th className="py-1">Quando</th></tr></thead>
              <tbody>
                {Object.entries(WEBHOOK_EVENTS).map(([k, v]) => <tr key={k} className="border-t border-base"><td className="py-1.5 pr-3"><C>{k}</C></td><td className="py-1.5">{v}</td></tr>)}
                <tr className="border-t border-base"><td className="py-1.5 pr-3"><C>webhook.test</C></td><td className="py-1.5">Botão “Testar” na tela do cliente</td></tr>
              </tbody>
            </table>
          </div>
        </section>

        <section className="space-y-2">
          <h2 className="text-lg font-semibold">5. Permissões que uma chave pode ter</h2>
          <ul className="grid gap-1 text-sm sm:grid-cols-2">
            {API_KEY_SCOPES.map((s) => <li key={s}><C>{s}</C> — {PERMISSIONS[s]}</li>)}
          </ul>
          <p className="text-sm text-muted">Usuários, configurações, assinatura, caixa e notas fiscais não ficam disponíveis por chave de API.</p>
        </section>

        <p className="border-t border-base pt-4 text-sm text-muted">Dúvidas técnicas: <a className="text-brand" href="mailto:suporte@distribuiflow.tech">suporte@distribuiflow.tech</a> · <a className="text-brand" target="_blank" rel="noreferrer" href={whatsappSupport('Olá! Tenho uma dúvida técnica sobre a API do DistribuiFlow.')}>WhatsApp {SUPPORT_WHATSAPP_LABEL}</a></p>
      </main>
    </div>
  );
}
