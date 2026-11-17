'use client';
import { Bar, BarChart, CartesianGrid, Cell, Legend, Line, LineChart, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { brl, date } from '@/lib/format';
import { prefersReducedMotion } from './alive';

/** Gráficos se desenham ao entrar (0,9 s); parados para quem pede menos animação. */
const anim = () => ({ isAnimationActive: !prefersReducedMotion(), animationDuration: 900, animationEasing: 'ease-out' as const });

const PALETTE = ['#2563EB', '#16A34A', '#F59E0B', '#DC2626', '#7C3AED', '#0891B2', '#DB2777', '#65A30D'];
const axis = { fontSize: 11, fill: 'var(--muted)' };
const tooltipStyle = { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, fontSize: 12 };
const short = (v: number) => (Math.abs(v) >= 1000 ? `${(v / 1000).toFixed(1).replace('.', ',')}k` : String(Math.round(v)));

export function MoneyBars({ data, x, y, height = 240, horizontal, formatX }: { data: any[]; x: string; y: string; height?: number; horizontal?: boolean; formatX?: (v: any) => string }) {
  const rows = data.map((d) => ({ ...d, [y]: Number(d[y]) }));
  return (
    <ResponsiveContainer width="100%" height={height}>
      {horizontal ? (
        <BarChart data={rows} layout="vertical" margin={{ left: 10, right: 10 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" horizontal={false} />
          <XAxis type="number" tick={axis} tickFormatter={short} />
          <YAxis type="category" dataKey={x} tick={axis} width={120} />
          <Tooltip contentStyle={tooltipStyle} formatter={(v: any) => brl(v)} />
          <Bar {...anim()} dataKey={y} fill="#2563EB" radius={[0, 4, 4, 0]} />
        </BarChart>
      ) : (
        <BarChart data={rows}>
          <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
          <XAxis dataKey={x} tick={axis} tickFormatter={formatX} />
          <YAxis tick={axis} tickFormatter={short} width={45} />
          <Tooltip contentStyle={tooltipStyle} formatter={(v: any) => brl(v)} labelFormatter={(l) => (formatX ? formatX(l) : l)} />
          <Bar {...anim()} dataKey={y} fill="#2563EB" radius={[4, 4, 0, 0]} />
        </BarChart>
      )}
    </ResponsiveContainer>
  );
}

export function MoneyLine({ data, x, y, height = 240 }: { data: any[]; x: string; y: string; height?: number }) {
  const rows = data.map((d) => ({ ...d, [y]: Number(d[y]) }));
  return (
    <ResponsiveContainer width="100%" height={height}>
      <LineChart data={rows}>
        <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
        <XAxis dataKey={x} tick={axis} tickFormatter={(v) => date(v)} />
        <YAxis tick={axis} tickFormatter={short} width={45} />
        <Tooltip contentStyle={tooltipStyle} formatter={(v: any) => brl(v)} labelFormatter={(l) => date(l)} />
        <Line {...anim()} type="monotone" dataKey={y} stroke="#2563EB" strokeWidth={2} dot={{ r: 3 }} />
      </LineChart>
    </ResponsiveContainer>
  );
}

export function Donut({ data, name, value, height = 240, labels }: { data: any[]; name: string; value: string; height?: number; labels?: Record<string, string> }) {
  const rows = data.map((d) => ({ name: labels?.[d[name]] ?? d[name], value: Number(d[value]) }));
  return (
    <ResponsiveContainer width="100%" height={height}>
      <PieChart>
        <Pie {...anim()} data={rows} dataKey="value" nameKey="name" innerRadius="55%" outerRadius="85%" paddingAngle={2}>
          {rows.map((_, i) => <Cell key={i} fill={PALETTE[i % PALETTE.length]} />)}
        </Pie>
        <Tooltip contentStyle={tooltipStyle} formatter={(v: any) => brl(v)} />
        <Legend wrapperStyle={{ fontSize: 12 }} />
      </PieChart>
    </ResponsiveContainer>
  );
}

export function DueBuckets({ payable, receivable, height = 240 }: { payable: Record<string, string>; receivable: Record<string, string>; height?: number }) {
  const labels: Record<string, string> = { overdue: 'Vencido', d7: 'Até 7 dias', d30: '8–30 dias', later: '+30 dias' };
  const rows = Object.keys(labels).map((k) => ({ bucket: labels[k], pagar: Number(payable[k] ?? 0), receber: Number(receivable[k] ?? 0) }));
  return (
    <ResponsiveContainer width="100%" height={height}>
      <BarChart data={rows}>
        <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
        <XAxis dataKey="bucket" tick={axis} />
        <YAxis tick={axis} tickFormatter={short} width={45} />
        <Tooltip contentStyle={tooltipStyle} formatter={(v: any) => brl(v)} />
        <Legend wrapperStyle={{ fontSize: 12 }} />
        <Bar {...anim()} dataKey="receber" name="A receber" fill="#16A34A" radius={[4, 4, 0, 0]} />
        <Bar {...anim()} dataKey="pagar" name="A pagar" fill="#DC2626" radius={[4, 4, 0, 0]} />
      </BarChart>
    </ResponsiveContainer>
  );
}
