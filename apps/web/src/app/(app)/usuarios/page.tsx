'use client';
import { useQuery } from '@tanstack/react-query';
import { KeyRound, Plus } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useMe, usePerm } from '@/components/providers';
import { Badge, Button, Card, ConfirmDialog, DataTable, ErrorBox, Field, Input, Modal, PageHeader, Select, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { cn, date } from '@/lib/format';
import { useAction } from '@/lib/hooks';

const GROUPS: [string, string][] = [
  ['dashboard', 'Dashboard'], ['sales', 'Vendas / PDV'], ['cash', 'Caixa'], ['products', 'Produtos'], ['stock', 'Estoque'],
  ['purchases', 'Compras'], ['customers', 'Clientes'], ['suppliers', 'Fornecedores'], ['finance', 'Financeiro'],
  ['reports', 'Relatórios'], ['fiscal', 'Fiscal'], ['audit', 'Auditoria'], ['users', 'Usuários'], ['settings', 'Configurações'], ['subscription', 'Assinatura'],
];
const OWNER_ONLY = new Set(['subscription.manage']);

/** Seletor de permissões agrupado por módulo. Só habilita o que o usuário logado pode conceder. */
function PermissionPicker({ value, onChange, disabled }: { value: string[]; onChange: (v: string[]) => void; disabled?: boolean }) {
  const can = usePerm();
  const catalog = useQuery({ queryKey: ['perm-catalog'], queryFn: () => api('/roles/permissions') });
  if (!catalog.data) return <Spinner />;
  const set = new Set(value);
  const grantable = (k: string) => !disabled && can(k) && !OWNER_ONLY.has(k);
  const toggle = (k: string, on: boolean) => onChange(on ? [...new Set([...value, k])] : value.filter((x) => x !== k));
  return (
    <div className="grid gap-3 md:grid-cols-2">
      {GROUPS.map(([prefix, label]) => {
        const items = catalog.data.filter((p: any) => p.key.split('.')[0] === prefix);
        if (!items.length) return null;
        const enabled = items.filter((p: any) => grantable(p.key));
        const allOn = enabled.length > 0 && enabled.every((p: any) => set.has(p.key));
        return (
          <div key={prefix} className="rounded-lg border border-base p-3">
            <div className="mb-1 flex items-center justify-between">
              <p className="text-sm font-semibold">{label}</p>
              {enabled.length > 1 && (
                <button type="button" className="text-xs text-brand" onClick={() => onChange(allOn ? value.filter((k) => !enabled.some((p: any) => p.key === k)) : [...new Set([...value, ...enabled.map((p: any) => p.key)])])}>
                  {allOn ? 'Desmarcar todas' : 'Marcar todas'}
                </button>
              )}
            </div>
            {items.map((p: any) => (
              <label key={p.key} className={cn('flex items-start gap-2 py-0.5 text-sm', !grantable(p.key) && 'opacity-50')} title={!can(p.key) ? 'Você não possui esta permissão, então não pode concedê-la' : undefined}>
                <input type="checkbox" className="mt-1" disabled={!grantable(p.key)} checked={set.has(p.key)} onChange={(e) => toggle(p.key, e.target.checked)} />
                <span>{p.description}</span>
              </label>
            ))}
          </div>
        );
      })}
    </div>
  );
}

function NewUser({ roles, advanced, onClose }: { roles: any[]; advanced: boolean; onClose: () => void }) {
  const [f, setF] = useState({ name: '', email: '', temporaryPassword: '', roleKey: 'cashier' });
  const [custom, setCustom] = useState(false);
  const [perms, setPerms] = useState<string[]>([]);
  const base = roles.find((r) => r.key === f.roleKey);
  useEffect(() => { if (base) setPerms(base.permissions.filter((p: string) => !OWNER_ONLY.has(p))); }, [f.roleKey, base]);
  const create = useAction(() => api('/users', { body: { ...f, ...(custom ? { permissions: perms } : {}) } }), { success: 'Usuário criado. Envie a senha temporária por um canal seguro.', invalidate: ['users', 'roles'], onSuccess: onClose });
  return (
    <Modal open onClose={onClose} title="Novo usuário" size="xl" footer={<><Button variant="secondary" onClick={onClose}>Cancelar</Button><Button loading={create.isPending} disabled={!f.name || !f.email || f.temporaryPassword.length < 8 || (custom && !perms.length)} onClick={() => create.mutate(undefined)}>Criar usuário</Button></>}>
      <div className="grid gap-3 md:grid-cols-2">
        <Field label="Nome *"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="E-mail *"><Input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
        <Field label="Senha temporária *" hint="Mín. 8 caracteres com letras e números."><Input type="password" autoComplete="new-password" value={f.temporaryPassword} onChange={(e) => setF({ ...f, temporaryPassword: e.target.value })} /></Field>
        <Field label="Perfil" hint={custom ? 'Usado como ponto de partida das permissões abaixo' : 'Permissões padrão do perfil'}>
          <Select value={f.roleKey} onChange={(e) => setF({ ...f, roleKey: e.target.value })}>{roles.filter((r) => r.key !== 'owner' && !r.personal).map((r) => <option key={r.key} value={r.key}>{r.name}</option>)}</Select>
        </Field>
      </div>
      <div className="mt-4 rounded-lg border border-base p-3">
        <label className="flex items-center gap-2 text-sm font-medium">
          <input type="checkbox" checked={custom} disabled={!advanced} onChange={(e) => setCustom(e.target.checked)} /> Selecionar permissões individualmente
        </label>
        {!advanced && <p className="mt-1 text-xs text-muted">Permissões individuais estão disponíveis nos planos Pro e Business. No seu plano, o usuário recebe as permissões do perfil escolhido.</p>}
        {!custom && base && <p className="mt-2 text-xs text-muted">O perfil <b>{base.name}</b> inclui {base.permissions.length} permissões.</p>}
        {custom && <div className="mt-3"><p className="mb-2 text-xs text-muted">{perms.length} permissão(ões) selecionada(s). Você só pode conceder permissões que você mesmo possui.</p><PermissionPicker value={perms} onChange={setPerms} /></div>}
      </div>
      <ErrorBox error={create.error} />
    </Modal>
  );
}

function EditPermissions({ member, advanced, onClose }: { member: any; advanced: boolean; onClose: () => void }) {
  const [perms, setPerms] = useState<string[]>(member.role.permissions.map((p: any) => p.permissionKey));
  const save = useAction(() => api(`/users/${member.id}/permissions`, { method: 'PUT', body: { permissions: perms } }), { success: 'Permissões atualizadas. Valem a partir da próxima ação do usuário.', invalidate: ['users', 'roles'], onSuccess: onClose });
  return (
    <Modal open onClose={onClose} title={`Permissões — ${member.user.name}`} size="xl" footer={advanced && <><Button variant="secondary" onClick={onClose}>Cancelar</Button><Button loading={save.isPending} disabled={!perms.length} onClick={() => save.mutate(undefined)}>Salvar permissões</Button></>}>
      <p className="mb-3 text-sm text-muted">Perfil atual: <b>{member.role.name}</b>. {advanced ? 'Ao salvar, o usuário passa a ter um perfil personalizado; os demais usuários do perfil não são afetados.' : 'Permissões individuais disponíveis nos planos Pro e Business.'}</p>
      <PermissionPicker value={perms} onChange={setPerms} disabled={!advanced} />
    </Modal>
  );
}

export default function UsersPage() {
  const { data: me } = useMe();
  const can = usePerm();
  const users = useQuery({ queryKey: ['users'], queryFn: () => api('/users') });
  const roles = useQuery({ queryKey: ['roles'], queryFn: () => api('/roles') });
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<any>(null);
  const [editRole, setEditRole] = useState<any>(null);
  const [resetting, setResetting] = useState<any>(null);
  const resetMfa = useAction((id: string) => api(`/users/${id}/reset-mfa`, { body: {} }), { success: '2FA redefinido: o usuário deve configurar de novo no próximo acesso', invalidate: ['users'], onSuccess: () => setResetting(null) });
  const [rolePerms, setRolePerms] = useState<string[]>([]);
  const advanced = !!me?.activeTenant?.plan?.features.includes('advanced_permissions');
  const update = useAction(({ id, body }: { id: string; body: any }) => api(`/users/${id}`, { method: 'PATCH', body }), { success: 'Usuário atualizado', invalidate: ['users'] });
  const saveRole = useAction(() => api(`/roles/${editRole.id}/permissions`, { method: 'PUT', body: { permissions: rolePerms } }), { success: 'Permissões do perfil salvas', invalidate: ['roles', 'users'], onSuccess: () => setEditRole(null) });
  const standardRoles = useMemo(() => (roles.data ?? []).filter((r: any) => !r.personal), [roles.data]);

  return (
    <div>
      <PageHeader title="Usuários e permissões" description={`Plano ${me?.activeTenant?.plan?.name ?? ''} · permissões verificadas no servidor em toda operação.`} actions={<Button onClick={() => setCreating(true)}><Plus className="h-4 w-4" /> Novo usuário</Button>} />
      <Card title="Usuários">
        {users.isLoading ? <Spinner /> : (
          <DataTable rows={users.data ?? []} columns={[
            { key: 'name', label: 'Nome', render: (m: any) => m.user.name }, { key: 'email', label: 'E-mail', render: (m: any) => m.user.email },
            { key: 'role', label: 'Perfil', render: (m: any) => {
              const personal = m.role.key.startsWith('user-');
              if (m.role.key === 'owner' || m.user.id === me?.user.id) return m.role.name;
              return (
                <div className="flex items-center gap-2">
                  <Select className="h-8 w-44" value={personal ? '' : m.role.key} onChange={(e) => e.target.value && update.mutate({ id: m.id, body: { roleKey: e.target.value } })}>
                    {personal && <option value="">Personalizado</option>}
                    {standardRoles.filter((r: any) => r.key !== 'owner').map((r: any) => <option key={r.key} value={r.key}>{r.name}</option>)}
                  </Select>
                  {personal && <Badge tone="blue">{m.role.permissions.length} permissões</Badge>}
                </div>
              );
            } },
            { key: 'mfa', label: '2FA', render: (m: any) => (m.user.mfaEnabled ? <Badge tone="green">Ativo</Badge> : <Badge>—</Badge>) },
            { key: 'createdAt', label: 'Desde', render: (m: any) => date(m.createdAt) },
            { key: 'active', label: 'Status', render: (m: any) => (m.active ? <Badge tone="green">Ativo</Badge> : <Badge>Inativo</Badge>) },
            { key: 'a', label: '', align: 'right', render: (m: any) => m.role.key !== 'owner' && m.user.id !== me?.user.id && (
              <div className="flex justify-end gap-1">
                <Button size="sm" variant="ghost" onClick={() => setEditing(m)}><KeyRound className="h-4 w-4" /> Permissões</Button>
                {m.user.mfaEnabled && <Button size="sm" variant="ghost" onClick={() => setResetting(m)}>Redefinir 2FA</Button>}
                <Button size="sm" variant="ghost" onClick={() => update.mutate({ id: m.id, body: { active: !m.active } })}>{m.active ? 'Desativar' : 'Reativar'}</Button>
              </div>
            ) },
          ]} />
        )}
      </Card>
      <Card title="Perfis padrão" className="mt-4">
        <p className="mb-2 text-xs text-muted">Alterar um perfil padrão afeta todos os usuários que o utilizam. Para ajustar só uma pessoa, use “Permissões” na lista acima.</p>
        <DataTable rows={standardRoles} columns={[
          { key: 'name', label: 'Perfil' }, { key: 'n', label: 'Permissões', align: 'right', render: (r: any) => r.permissions.length },
          { key: 'a', label: '', align: 'right', render: (r: any) => <Button size="sm" variant="ghost" disabled={r.key === 'owner'} onClick={() => { setEditRole(r); setRolePerms(r.permissions); }}>{advanced && can('users.manage') ? 'Editar' : 'Ver'}</Button> },
        ]} />
      </Card>
      {creating && roles.data && <NewUser roles={roles.data} advanced={advanced} onClose={() => setCreating(false)} />}
      {editing && <EditPermissions member={editing} advanced={advanced} onClose={() => setEditing(null)} />}
      <ConfirmDialog open={!!resetting} danger title="Redefinir verificação em duas etapas" confirmLabel="Redefinir" loading={resetMfa.isPending} onClose={() => setResetting(null)} onConfirm={() => resetMfa.mutate(resetting.id)}
        message={<>Use apenas se <b>{resetting?.user.name}</b> perdeu o celular e os códigos de recuperação. O 2FA é desligado, todas as sessões dele são encerradas e a ação fica na auditoria. Confirme a identidade da pessoa antes.</>} />
      <Modal open={!!editRole} onClose={() => setEditRole(null)} title={`Perfil — ${editRole?.name}`} size="xl" footer={advanced && <Button loading={saveRole.isPending} onClick={() => saveRole.mutate(undefined)}>Salvar perfil</Button>}>
        <PermissionPicker value={rolePerms} onChange={setRolePerms} disabled={!advanced} />
      </Modal>
    </div>
  );
}
