import { Logo } from '@/components/logo';

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className="grid min-h-screen lg:grid-cols-2">
      <aside className="hidden flex-col justify-between bg-gradient-to-br from-brand-dark to-brand p-10 text-white lg:flex">
        <Logo className="text-white [&_span_span]:text-blue-200" />
        <div className="max-w-md space-y-4">
          <h2 className="text-3xl font-semibold leading-tight">Gestão completa para distribuidoras.</h2>
          <p className="text-blue-100">Estoque com conversão de embalagens, compras, PDV, frente de caixa e financeiro integrados — com os dados de cada empresa totalmente isolados.</p>
        </div>
        <p className="text-xs text-blue-200">© DistribuiFlow</p>
      </aside>
      <div className="flex items-center justify-center p-6">
        <div className="w-full max-w-md">
          <div className="mb-8 lg:hidden"><Logo /></div>
          {children}
        </div>
      </div>
    </main>
  );
}
