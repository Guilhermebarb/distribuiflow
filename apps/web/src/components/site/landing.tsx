import {
  ArrowRight, BarChart3, Bike, Boxes, Check, CloudOff, CreditCard, FileText, Gift, Lock, MessageCircle,
  Printer, QrCode, Recycle, ScanBarcode, Sheet, ShoppingCart, Smartphone, Target, Wine, Zap,
} from 'lucide-react';
import { AnimatedPdv, Reveal, Segment, SegmentCarousel } from './motion';
import { DemoVideoButton } from './demo-video';
import { SiteBeacon } from './beacon';
import { SUPPORT_WHATSAPP_LABEL, whatsappSupport, STATUS_PAGE_URL } from '@/lib/site';

/** Site público do DistribuiFlow (distribuiflow.tech). Componente de servidor: sem JavaScript no navegador. */
export type PublicPlan = { code: string; name: string; priceMonthly: string; maxUsers: number | null; features: string[] };
export type Founder = { slotsLeft: number; pct: number; charges: number };

const FEATURE_LABELS: Record<string, string> = {
  sales: 'PDV, vendas e comandas',
  cash: 'Caixa com abertura e fechamento',
  stock: 'Estoque, inventário e vasilhames',
  purchases: 'Compras e entrada de mercadoria',
  finance_basic: 'Financeiro: contas a pagar e receber',
  price_lists: 'Tabelas de preço para atacado',
  advanced_permissions: 'Permissões por perfil de usuário',
  extra_reports: 'Relatórios avançados',
  integrations: 'iFood, WhatsApp, Mercado Pago, Pix/boleto e nota fiscal',
  deliveries: 'Entregas, rotas e app do entregador',
  automations: 'Automações e cobrança automática',
  field_sales: 'Vendedor externo com app no celular',
};
const FEATURE_ORDER = Object.keys(FEATURE_LABELS);

function Mark({ className = 'h-8 w-8' }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden>
      <rect width="32" height="32" rx="8" fill="#2563EB" />
      <path d="M8 10h9a6 6 0 0 1 0 12H8z" fill="none" stroke="#fff" strokeWidth="2.6" strokeLinejoin="round" />
      <path d="M13 16h11" stroke="#93C5FD" strokeWidth="2.6" strokeLinecap="round" />
    </svg>
  );
}

export function Logo({ light }: { light?: boolean }) {
  return (
    <span className="inline-flex items-center gap-2 text-lg font-bold tracking-tight">
      <Mark />
      <span className={light ? 'text-white' : 'text-slate-900'}>Distribui<span className={light ? 'text-blue-300' : 'text-blue-600'}>Flow</span></span>
    </span>
  );
}

const brl = (v: string | number) => Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 });

const INTEGRATIONS = [
  { icon: MessageCircle, name: 'iFood', text: 'Pedidos caem direto na central, com confirmação e cancelamento por lá.', tone: 'bg-red-50 text-red-600' },
  { icon: Smartphone, name: 'WhatsApp oficial', text: 'Conversas com clientes e avisos de pedido pela API oficial da Meta.', tone: 'bg-emerald-50 text-emerald-600' },
  { icon: CreditCard, name: 'Mercado Pago Point', text: 'O valor vai direto para a maquininha; a venda fecha quando aprova.', tone: 'bg-sky-50 text-sky-600' },
  { icon: QrCode, name: 'Asaas', text: 'Pix e boleto com baixa automática quando o cliente paga.', tone: 'bg-blue-50 text-blue-600' },
  { icon: FileText, name: 'Focus NFe', text: 'Emissão de NFC-e e NF-e direto da venda, com XML guardado.', tone: 'bg-indigo-50 text-indigo-600' },
  { icon: Printer, name: 'Impressoras térmicas', text: 'Comprovante, conta da mesa e abertura da gaveta de dinheiro.', tone: 'bg-slate-100 text-slate-700' },
  { icon: ScanBarcode, name: 'Leitores de código de barras', text: 'USB, bluetooth ou a câmera do celular, no caixa e no inventário.', tone: 'bg-amber-50 text-amber-600' },
  { icon: Sheet, name: 'Excel e planilhas', text: 'Importe seus produtos e exporte relatórios quando quiser.', tone: 'bg-green-50 text-green-700' },
];

const SEGMENTS: Segment[] = [
  { title: 'Depósito e disk bebidas', bullets: ['Depósitos de bebidas', 'Disk bebidas', 'Disk água e galões'], image: '/site/seg-deposito.webp', alt: 'Galões de água de 20 litros enfileirados' },
  { title: 'Adega e conveniência', bullets: ['Adegas', 'Lojas de conveniência', 'Empórios'], image: '/site/seg-adega.webp', alt: 'Prateleiras com vinhos e destilados' },
  { title: 'Bar e petiscaria', bullets: ['Bares', 'Petiscarias', 'Quiosques e choperias'], image: '/site/seg-bar.webp', alt: 'Amigos à mesa de um bar com petiscos e bebidas' },
  { title: 'Distribuidora atacadista', bullets: ['Distribuidoras', 'Revenda para bares e mercados', 'Atacarejos'], image: '/site/seg-distribuidora.webp', alt: 'Armazém com paletes e empilhadeira' },
];

const FEATURES = [
  { icon: ShoppingCart, title: 'PDV e comandas', text: 'Leitor de código de barras, atalhos de teclado, várias formas de pagamento, comandas e mesas. Funciona até sem internet.' },
  { icon: Boxes, title: 'Estoque sem surpresa', text: 'Entrada por nota, inventário pelo celular, alerta de estoque baixo, lotes e validade.' },
  { icon: Recycle, title: 'Vasilhames e comodato', text: 'Saldo de cascos por cliente, cobrança do casco não devolvido e termo de comodato para freezers e chopeiras.' },
  { icon: MessageCircle, title: 'Central de pedidos', text: 'iFood, WhatsApp e link de pedidos próprio numa tela só, com acompanhamento para o cliente.' },
  { icon: Bike, title: 'Entregas e rotas', text: 'Monte rotas, acompanhe pelo app do entregador e faça o acerto no fim do dia.' },
  { icon: Target, title: 'Vendedor externo', text: 'Carteira de clientes, visitas e pedidos pelo celular, mesmo sem sinal. Comissão calculada sozinha.' },
  { icon: CreditCard, title: 'Financeiro e cobrança', text: 'Pix, boleto e maquininha integrados. Lembretes automáticos para quem está em atraso.' },
  { icon: FileText, title: 'Nota fiscal e contador', text: 'NFC-e e NF-e, etiquetas de gôndola e os arquivos do mês prontos para o contador.' },
  { icon: Gift, title: 'Fidelidade e promoções', text: 'Cashback, preço de atacado, "leve X pague Y" e combos com baixa automática no estoque.' },
];

const DIFFS = [
  { icon: CloudOff, title: 'Vende sem internet', text: 'Se a conexão cair, o caixa continua vendendo e tudo é registrado sozinho quando ela volta.' },
  { icon: Wine, title: 'Feito para bebidas', text: 'Cascos, comodato, combos, venda por caixa e unidade: a rotina do setor, não um sistema genérico.' },
  { icon: Zap, title: 'Nada para instalar', text: 'Funciona no navegador do computador e no celular. Atualizações automáticas, sem custo extra.' },
  { icon: Lock, title: 'Seus dados protegidos', text: 'Informações de cada empresa isoladas, acesso por perfil, autenticação em dois fatores e cópias de segurança.' },
];

const STEPS = [
  { n: '1', title: 'Cadastre sua empresa', text: 'Leva 2 minutos. Não pedimos cartão de crédito.' },
  { n: '2', title: 'Coloque seus produtos', text: 'Importe sua planilha ou traga tudo do sistema antigo: produtos, clientes, estoque e fiado. Ajudamos sem custo.' },
  { n: '3', title: 'Comece a vender', text: 'Abra o caixa e venda. Ative pedidos, entregas e nota fiscal quando quiser.' },
];

const FAQ = [
  ['Preciso instalar alguma coisa?', 'Não. O DistribuiFlow funciona pelo navegador, no computador ou no celular. Se quiser, dá para instalar como aplicativo com um clique.'],
  ['E se a internet cair?', 'O PDV continua vendendo: os produtos e preços ficam guardados no computador do caixa, e as vendas são registradas no sistema automaticamente quando a conexão volta.'],
  ['Emite nota fiscal?', 'Sim, NFC-e e NF-e, nos planos Pro e Business. Para emitir, a empresa precisa do certificado digital (A1) e do cadastro na SEFAZ do seu estado.'],
  ['Funciona com iFood e WhatsApp?', 'Sim. Os pedidos do iFood e as mensagens do WhatsApp oficial da empresa chegam na Central de pedidos, junto com o link de pedidos próprio.'],
  ['Já uso outro sistema. Perco meus dados se trocar?', 'Não. Você exporta as planilhas do sistema atual e traz para o DistribuiFlow os produtos, clientes, fornecedores, estoque, fiado, contas a pagar e cascos com clientes. O sistema reconhece as colunas da sua planilha e confere tudo antes de gravar. E, se preferir, a gente faz a migração com você, sem custo.'],
  ['Como funciona o teste grátis?', 'São 14 dias grátis no plano Essencial, sem cartão. Durante o teste você troca de plano quando quiser, direto no sistema.'],
  ['Meus dados ficam seguros?', 'Sim. As informações de cada empresa ficam isoladas, cada pessoa só acessa o que o perfil permite e há cópias de segurança. Seguimos a LGPD.'],
];

export function Landing({ plans, appUrl, trialDays = 14, yearlyMonths = 10, founder = null }: { plans: PublicPlan[] | null; appUrl: string; trialDays?: number; yearlyMonths?: number; founder?: Founder | null }) {
  const signup = `${appUrl}/cadastro`;
  const login = `${appUrl}/login`;
  const recommended = plans && plans.length >= 3 ? plans[1].code : null;
  return (
    <div className="min-h-screen bg-white text-slate-700 [&_h1]:text-slate-900 [&_h2]:text-slate-900 [&_h3]:text-slate-900">
      <noscript><style>{'.df-reveal{opacity:1!important;transform:none!important}'}</style></noscript>
      <SiteBeacon />
      {/* Contato rápido: conversa no WhatsApp do suporte (ícone genérico de conversa, sem logo de terceiros). */}
      <a href={whatsappSupport('Olá! Vim pelo site e quero conhecer o DistribuiFlow.')} target="_blank" rel="noreferrer" aria-label="Fale conosco no WhatsApp"
        className="fixed bottom-5 right-5 z-50 inline-flex items-center gap-2 rounded-full bg-emerald-500 px-5 py-3.5 font-bold text-white shadow-xl shadow-emerald-600/30 transition hover:scale-105 hover:bg-emerald-600">
        <MessageCircle className="h-6 w-6" /><span className="hidden sm:inline">Fale conosco no WhatsApp</span>
      </a>
      {/* Topo */}
      <header className="sticky top-0 z-30 border-b border-slate-200/70 bg-white/85 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-6xl items-center gap-3 px-4 sm:gap-6 sm:px-6">
          <a href="#inicio" aria-label="DistribuiFlow — início"><Logo /></a>
          <nav className="hidden items-center gap-6 text-sm font-medium text-slate-600 md:flex">
            <a href="#funcionalidades" className="hover:text-blue-600">Funcionalidades</a>
            <a href="#para-quem" className="hover:text-blue-600">Para quem é</a>
            <a href="#planos" className="hover:text-blue-600">Planos</a>
            <a href="#duvidas" className="hover:text-blue-600">Dúvidas</a>
          </nav>
          <div className="ml-auto flex items-center gap-2">
            <a href={login} className="whitespace-nowrap rounded-lg px-2 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-100 sm:px-3">Entrar</a>
            <a href={signup} className="whitespace-nowrap rounded-lg bg-blue-600 px-3 py-2 text-sm font-semibold text-white shadow-sm hover:bg-blue-700 sm:px-4">Teste grátis</a>
          </div>
        </div>
      </header>

      <main id="inicio">
        {/* Abertura */}
        <section className="relative overflow-hidden bg-gradient-to-br from-blue-950 via-blue-800 to-blue-600 text-white">
          <div className="df-drift pointer-events-none absolute -right-40 -top-40 h-[30rem] w-[30rem] rounded-full bg-white/5" />
          <div className="df-drift-rev pointer-events-none absolute -bottom-48 -left-24 h-[26rem] w-[26rem] rounded-full bg-sky-300/10" />
          <div className="df-drift pointer-events-none absolute left-1/2 top-1/3 h-72 w-72 rounded-full bg-indigo-400/10 blur-3xl" />
          <div className="relative mx-auto grid max-w-6xl items-center gap-12 px-4 py-16 sm:px-6 md:py-24 lg:grid-cols-2">
            <div>
              <div className="df-pop"><p className="inline-flex items-center gap-2 rounded-full bg-white/10 px-3 py-1 text-xs font-semibold text-blue-100 ring-1 ring-white/20"><Wine className="h-3.5 w-3.5" /> Feito para o setor de bebidas</p></div>
              <div className="df-pop" style={{ animationDelay: '80ms' }}><h1 className="mt-5 text-4xl font-extrabold leading-[1.1] tracking-tight !text-white sm:text-5xl">
                Gestão completa para depósitos e <span className="df-shine">distribuidoras de bebidas</span>
              </h1></div>
              <div className="df-pop" style={{ animationDelay: '160ms' }}><p className="mt-5 max-w-xl text-lg text-blue-100">
                Do balcão ao atacado: PDV, estoque, pedidos do iFood e WhatsApp, entregas e nota fiscal num só sistema. E o caixa continua vendendo até sem internet.
              </p></div>
              <div className="df-pop" style={{ animationDelay: '240ms' }}><div className="mt-8 flex flex-wrap gap-3">
                <a href={signup} className="df-ring group inline-flex items-center gap-2 rounded-xl bg-white px-6 py-3.5 text-base font-bold text-blue-700 shadow-lg shadow-blue-950/30 hover:bg-blue-50">
                  Começar teste grátis de {trialDays} dias <ArrowRight className="h-5 w-5 transition-transform group-hover:translate-x-1" />
                </a>
                <DemoVideoButton />
              </div></div>
              <ul className="mt-6 flex flex-wrap gap-x-5 gap-y-2 text-sm text-blue-100">
                {['Sem cartão de crédito', 'Nada para instalar', 'Computador e celular'].map((t) => (
                  <li key={t} className="flex items-center gap-1.5"><Check className="h-4 w-4 text-emerald-300" /> {t}</li>
                ))}
              </ul>
            </div>
            <div className="df-pop" style={{ animationDelay: '200ms' }}><AnimatedPdv /></div>
          </div>
        </section>

        {/* Integra com — carrossel (nomes e o que o sistema faz; sem logotipos de terceiros) */}
        <section className="overflow-hidden border-b border-slate-200 bg-white py-14" aria-labelledby="integra-titulo">
          <div className="mx-auto max-w-6xl px-4 sm:px-6">
            <Reveal>
              <p className="text-center text-sm font-semibold uppercase tracking-wider text-blue-600">Integra com</p>
              <h2 id="integra-titulo" className="mt-2 text-center text-2xl font-extrabold tracking-tight sm:text-3xl">Conectado às ferramentas que o seu negócio já usa</h2>
            </Reveal>
          </div>
          <div className="df-marquee-wrap relative mt-10">
            <div className="pointer-events-none absolute inset-y-0 left-0 z-10 w-16 bg-gradient-to-r from-white to-transparent sm:w-32" />
            <div className="pointer-events-none absolute inset-y-0 right-0 z-10 w-16 bg-gradient-to-l from-white to-transparent sm:w-32" />
            <div className="df-marquee flex w-max gap-4" style={{ animationDuration: '55s' }}>
              {[0, 1].map((k) => (
                <div key={k} className="flex gap-4" aria-hidden={k === 1}>
                  {INTEGRATIONS.map(({ icon: Icon, name, text, tone }) => (
                    <div key={name} className="df-lift group flex w-72 shrink-0 items-start gap-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                      <span className={`df-icon flex h-12 w-12 shrink-0 items-center justify-center rounded-xl ${tone}`}><Icon className="h-6 w-6" /></span>
                      <div className="min-w-0">
                        <p className="font-bold text-slate-900">{name}</p>
                        <p className="mt-0.5 text-sm leading-snug">{text}</p>
                      </div>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </div>
          <p className="mx-auto mt-8 max-w-3xl px-4 text-center text-xs text-slate-500">
            As marcas citadas pertencem aos seus donos. O DistribuiFlow se conecta a esses serviços pelas integrações oficiais de cada um; a conta em cada serviço é da sua empresa.
          </p>
        </section>

        {/* Para quem é */}
        <section id="para-quem" className="scroll-mt-20 bg-slate-50 py-20">
          <div className="mx-auto max-w-6xl px-4 sm:px-6">
            <Reveal>
            <p className="text-sm font-semibold uppercase tracking-wider text-blue-600">Para quem é</p>
            <h2 className="mt-2 max-w-2xl text-3xl font-extrabold tracking-tight sm:text-4xl">Do balcão do bairro à distribuidora que atende centenas de clientes</h2>
            </Reveal>
            <Reveal delay={100} className="mt-10">
              <SegmentCarousel items={SEGMENTS} href={signup} />
            </Reveal>
            <p className="mt-8 text-center text-sm text-slate-600">
              Também atende <a href="/sistema-para-disk-gas" className="font-semibold text-blue-600 hover:underline">disk gás</a> e <a href="/sistema-para-distribuidora-de-agua" className="font-semibold text-blue-600 hover:underline">distribuidora de água</a>: troca de botijão e galão, vazios e entregas.
            </p>
          </div>
        </section>

        {/* Funcionalidades */}
        <section id="funcionalidades" className="scroll-mt-20 py-20">
          <div className="mx-auto max-w-6xl px-4 sm:px-6">
            <Reveal>
            <p className="text-sm font-semibold uppercase tracking-wider text-blue-600">Funcionalidades</p>
            <h2 className="mt-2 max-w-2xl text-3xl font-extrabold tracking-tight sm:text-4xl">Tudo o que a operação de bebidas precisa, conversando entre si</h2>
            <p className="mt-4 max-w-2xl text-lg">Uma venda no balcão baixa o estoque, entra no caixa, gera cashback para o cliente e já fica pronta para a nota e para o contador.</p>
            </Reveal>
            <div className="mt-12 grid gap-x-8 gap-y-10 sm:grid-cols-2 lg:grid-cols-3">
              {FEATURES.map(({ icon: Icon, title, text }, i) => (
                <Reveal key={title} delay={(i % 3) * 90}>
                  <div className="group flex gap-4 rounded-2xl p-3 transition-colors hover:bg-blue-50/60">
                    <span className="df-icon flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-blue-600 text-white shadow-md shadow-blue-600/25"><Icon className="h-5 w-5" /></span>
                    <div><h3 className="font-bold">{title}</h3><p className="mt-1 text-sm leading-relaxed">{text}</p></div>
                  </div>
                </Reveal>
              ))}
            </div>
          </div>
        </section>

        {/* Diferenciais */}
        <section className="bg-blue-950 py-20 text-white">
          <div className="mx-auto max-w-6xl px-4 sm:px-6">
            <Reveal>
            <h2 className="max-w-2xl text-3xl font-extrabold tracking-tight !text-white sm:text-4xl">Por que o DistribuiFlow</h2>
            </Reveal>
            <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {DIFFS.map(({ icon: Icon, title, text }, i) => (
                <Reveal key={title} delay={i * 90}>
                <div className="group h-full rounded-2xl bg-white/5 p-6 ring-1 ring-white/10 transition duration-300 hover:-translate-y-1.5 hover:bg-white/10 hover:ring-sky-300/40">
                  <Icon className="df-icon h-6 w-6 text-sky-300" />
                  <h3 className="mt-4 font-bold !text-white">{title}</h3>
                  <p className="mt-1.5 text-sm leading-relaxed text-blue-100">{text}</p>
                </div>
                </Reveal>
              ))}
            </div>
          </div>
        </section>

        {/* Como começar */}
        <section className="py-20">
          <div className="mx-auto max-w-6xl px-4 sm:px-6">
            <Reveal>
            <h2 className="text-center text-3xl font-extrabold tracking-tight sm:text-4xl">Comece hoje, em três passos</h2>
            </Reveal>
            <div className="mt-12 grid gap-6 md:grid-cols-3">
              {STEPS.map((s, i) => (
                <Reveal key={s.n} delay={i * 150}>
                  <div className="df-lift group relative h-full rounded-2xl border border-slate-200 p-6 text-center">
                    <span className="df-icon mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-blue-600 text-lg font-extrabold text-white">{s.n}</span>
                    <h3 className="mt-4 font-bold">{s.title}</h3>
                    <p className="mt-1.5 text-sm">{s.text}</p>
                  </div>
                </Reveal>
              ))}
            </div>
          </div>
        </section>

        {/* Planos */}
        <section id="planos" className="scroll-mt-20 bg-slate-50 py-20">
          <div className="mx-auto max-w-6xl px-4 sm:px-6">
            <Reveal>
            <p className="text-center text-sm font-semibold uppercase tracking-wider text-blue-600">Planos</p>
            <h2 className="mt-2 text-center text-3xl font-extrabold tracking-tight sm:text-4xl">Um plano para cada tamanho de operação</h2>
            <p className="mx-auto mt-4 max-w-2xl text-center text-lg">Teste grátis por {trialDays} dias no plano Essencial, sem cartão. Troque de plano quando quiser, direto no sistema.</p>
            {founder && founder.slotsLeft > 0 && (
              <p className="mx-auto mt-6 max-w-2xl rounded-2xl border border-amber-300 bg-amber-50 px-5 py-3 text-center text-sm text-amber-900">
                <b>Oferta de lançamento — cliente fundador:</b> {founder.pct}% de desconto nas {founder.charges} primeiras mensalidades.{' '}
                Restam <b>{founder.slotsLeft} de 5 vagas</b>. <a className="font-semibold underline" target="_blank" rel="noreferrer" href={whatsappSupport('Olá! Quero uma vaga de cliente fundador do DistribuiFlow.')}>Quero uma vaga</a>
              </p>
            )}
            </Reveal>
            {plans?.length ? (
              <div className={`mt-12 grid gap-6 ${plans.length >= 3 ? 'lg:grid-cols-3' : 'md:grid-cols-2'}`}>
                {plans.map((p, i) => {
                  const hot = p.code === recommended;
                  const feats = FEATURE_ORDER.filter((k) => p.features.includes(k));
                  return (
                    <Reveal key={p.code} delay={i * 120} className="h-full">
                    <div className={`df-lift relative flex h-full flex-col rounded-2xl bg-white p-7 shadow-sm ${hot ? 'df-ring ring-2 ring-blue-600 shadow-xl shadow-blue-600/10' : 'border border-slate-200'}`}>
                      {hot && <span className="absolute -top-3 left-7 rounded-full bg-blue-600 px-3 py-1 text-xs font-bold text-white">Recomendado</span>}
                      <h3 className="text-xl font-extrabold">{p.name}</h3>
                      <p className="mt-4 flex items-end gap-1"><span className="text-4xl font-extrabold text-slate-900">{brl(p.priceMonthly)}</span><span className="pb-1 text-sm">/mês</span></p>
                      <p className="mt-1 text-sm text-emerald-700">ou {brl(String(Number(p.priceMonthly) * yearlyMonths))}/ano — {12 - yearlyMonths} meses grátis</p>
                      <p className="mt-1 text-sm">{p.maxUsers ? `Até ${p.maxUsers} usuários` : 'Usuários ilimitados'}</p>
                      <ul className="mt-6 flex-1 space-y-2.5 text-sm">
                        {feats.map((k) => <li key={k} className="flex gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-500" /> {FEATURE_LABELS[k]}</li>)}
                      </ul>
                      <a href={signup} className={`mt-8 rounded-xl py-3 text-center font-bold ${hot ? 'bg-blue-600 text-white hover:bg-blue-700' : 'bg-slate-100 text-slate-900 hover:bg-slate-200'}`}>Começar teste grátis</a>
                    </div>
                    </Reveal>
                  );
                })}
              </div>
            ) : (
              <div className="mt-10 text-center"><a href={signup} className="inline-flex rounded-xl bg-blue-600 px-6 py-3.5 font-bold text-white hover:bg-blue-700">Começar teste grátis</a></div>
            )}
            <p className="mx-auto mt-8 max-w-2xl text-center text-sm">
              <b>Implantação assistida (opcional): R$ 397</b> — cadastramos seus produtos, configuramos a nota fiscal e treinamos sua equipe em 2 horas.
              Prefere fazer sozinho? O sistema tem passo a passo e é grátis.
            </p>
          </div>
        </section>

        {/* Dúvidas */}
        <section id="duvidas" className="scroll-mt-20 py-20">
          <div className="mx-auto max-w-3xl px-4 sm:px-6">
            <Reveal>
            <h2 className="text-center text-3xl font-extrabold tracking-tight sm:text-4xl">Perguntas frequentes</h2>
            </Reveal>
            <Reveal delay={100}>
            <div className="mt-10 divide-y divide-slate-200 rounded-2xl border border-slate-200">
              {FAQ.map(([q, a]) => (
                <details key={q} className="group px-6 py-4 [&_summary::-webkit-details-marker]:hidden">
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-4 font-semibold text-slate-900">
                    {q}<span className="text-xl text-blue-600 transition group-open:rotate-45">+</span>
                  </summary>
                  <p className="mt-3 text-sm leading-relaxed">{a}</p>
                </details>
              ))}
            </div>
            </Reveal>
          </div>
        </section>

        {/* Chamada final */}
        <section className="px-4 pb-20 sm:px-6">
          <Reveal>
          <div className="relative mx-auto max-w-6xl overflow-hidden rounded-3xl bg-gradient-to-br from-blue-700 to-blue-500 px-6 py-14 text-center text-white sm:px-12">
            <div className="df-drift pointer-events-none absolute -right-20 -top-20 h-64 w-64 rounded-full bg-white/10" />
            <div className="df-drift-rev pointer-events-none absolute -bottom-24 -left-16 h-64 w-64 rounded-full bg-sky-300/15" />
            <BarChart3 className="df-float relative mx-auto h-10 w-10 text-blue-200" />
            <h2 className="mx-auto mt-4 max-w-2xl text-3xl font-extrabold tracking-tight !text-white sm:text-4xl">Organize seu depósito ainda esta semana</h2>
            <p className="mx-auto mt-3 max-w-xl text-blue-100">{trialDays} dias grátis, sem cartão e sem compromisso. Em poucos minutos você já está vendendo.</p>
            <a href={signup} className="df-ring group relative mt-8 inline-flex items-center gap-2 rounded-xl bg-white px-7 py-3.5 font-bold text-blue-700 hover:bg-blue-50">Começar teste grátis <ArrowRight className="h-5 w-5 transition-transform group-hover:translate-x-1" /></a>
            <p className="mt-6 flex items-center justify-center gap-2 text-sm text-blue-100"><Smartphone className="h-4 w-4" /> Funciona no computador, no tablet e no celular</p>
          </div>
          </Reveal>
        </section>
      </main>

      {/* Rodapé */}
      <footer className="border-t border-slate-200 bg-slate-50">
        <div className="mx-auto grid max-w-6xl gap-8 px-4 py-12 sm:px-6 md:grid-cols-[1.5fr_1fr_1fr]">
          <div>
            <Logo />
            <p className="mt-3 max-w-sm text-sm">Gestão completa para depósitos e distribuidoras de bebidas: do balcão ao atacado.</p>
          </div>
          <div className="text-sm">
            <p className="font-semibold text-slate-900">Produto</p>
            <ul className="mt-3 space-y-2">
              <li><a href="#funcionalidades" className="hover:text-blue-600">Funcionalidades</a></li>
              <li><a href="#planos" className="hover:text-blue-600">Planos</a></li>
              <li><a href={signup} className="hover:text-blue-600">Teste grátis</a></li>
              <li><a href={login} className="hover:text-blue-600">Entrar</a></li>
              <li><a href="/sistema-para-adega" className="hover:text-blue-600">Sistema para adega</a></li>
              <li><a href="/sistema-para-deposito-de-bebidas" className="hover:text-blue-600">Sistema para depósito</a></li>
              <li><a href="/sistema-para-distribuidora-de-bebidas" className="hover:text-blue-600">Sistema para distribuidora</a></li>
              <li><a href="/sistema-para-disk-gas" className="hover:text-blue-600">Sistema para disk gás</a></li>
              <li><a href="/sistema-para-distribuidora-de-agua" className="hover:text-blue-600">Sistema para distribuidora de água</a></li>
            </ul>
          </div>
          <div className="text-sm">
            <p className="font-semibold text-slate-900">Contato e legal</p>
            <ul className="mt-3 space-y-2">
              <li><a href={whatsappSupport('Olá! Quero conhecer o DistribuiFlow.')} target="_blank" rel="noreferrer" className="hover:text-blue-600">WhatsApp {SUPPORT_WHATSAPP_LABEL}</a></li>
              <li><a href="mailto:suporte@distribuiflow.tech" className="hover:text-blue-600">suporte@distribuiflow.tech</a></li>
              <li><a href="/termos" className="hover:text-blue-600">Termos de uso</a></li>
              <li><a href="/privacidade" className="hover:text-blue-600">Política de privacidade</a></li>
              <li><a href="/tratamento-de-dados" className="hover:text-blue-600">Tratamento de dados (LGPD)</a></li>
            </ul>
          </div>
        </div>
        <div className="flex flex-col items-center justify-between gap-3 border-t border-slate-200 py-5 text-xs text-slate-500 sm:flex-row">
          <p>© {new Date().getFullYear()} DistribuiFlow. Todos os direitos reservados.</p>
          <a href={STATUS_PAGE_URL} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 rounded-full border border-slate-200 bg-white px-3 py-1.5 font-medium text-slate-600 transition hover:border-green-300 hover:text-green-700">
            <span className="relative flex h-2 w-2"><span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-green-400 opacity-60 motion-reduce:hidden" /><span className="relative inline-flex h-2 w-2 rounded-full bg-green-500" /></span>
            Status do sistema
          </a>
        </div>
      </footer>
    </div>
  );
}
