/**
 * Catálogo central de permissões (RBAC). As permissões são SEMPRE verificadas no backend;
 * o frontend usa este catálogo apenas para esconder ações que o usuário não pode executar.
 */
export const PERMISSIONS = {
  'dashboard.view': 'Visualizar dashboard',
  'products.view': 'Consultar produtos',
  'products.manage': 'Cadastrar e editar produtos',
  'products.price': 'Alterar custos e preços',
  'customers.view': 'Consultar clientes',
  'customers.manage': 'Cadastrar e editar clientes',
  'customers.export': 'Exportar dados de clientes',
  'customers.credit': 'Alterar limite de crédito e bloqueios',
  'suppliers.view': 'Consultar fornecedores',
  'suppliers.manage': 'Cadastrar e editar fornecedores',
  'stock.view': 'Consultar estoque',
  'stock.adjust': 'Lançar ajustes e perdas de estoque',
  'stock.inventory': 'Criar e contar inventários',
  'stock.inventory.approve': 'Aprovar ajustes de inventário',
  'stock.negative': 'Autorizar estoque negativo',
  'purchases.view': 'Consultar compras',
  'purchases.manage': 'Criar e aprovar pedidos de compra',
  'purchases.receive': 'Receber e conferir mercadorias',
  'sales.view': 'Consultar vendas',
  'sales.create': 'Registrar vendas no PDV',
  'sales.cancel': 'Cancelar vendas',
  'sales.return': 'Registrar devoluções',
  'sales.discount.override': 'Autorizar descontos acima do limite',
  'sales.credit.override': 'Autorizar venda acima do limite de crédito',
  'orders.view': 'Consultar a central de pedidos',
  'orders.manage': 'Lançar, confirmar e despachar pedidos',
  'deliveries.manage': 'Montar rotas de entrega e fazer o acerto dos entregadores',
  'deliveries.driver': 'Ver e registrar as próprias entregas (entregador)',
  'field.sell': 'Vender em campo (carteira própria de clientes, visitas e pedidos)',
  'field.manage': 'Gerenciar vendedores externos: carteiras, metas e visitas',
  'tabs.operate': 'Abrir comandas/mesas e lançar itens',
  'tabs.cancel_item': 'Cancelar itens já lançados em comandas',
  'cash.operate': 'Abrir, operar e fechar o próprio caixa',
  'cash.manage': 'Sangrias, suprimentos e retiradas',
  'cash.view_all': 'Consultar caixas de todos os operadores',
  'cash.review': 'Conferir fechamentos de caixa',
  'finance.view': 'Consultar financeiro',
  'finance.manage': 'Lançar e baixar contas a pagar/receber',
  'finance.transfer': 'Transferências entre contas',
  'reports.view': 'Relatórios operacionais',
  'reports.financial': 'Relatórios financeiros',
  'audit.view': 'Consultar auditoria',
  'users.manage': 'Gerenciar usuários e perfis',
  'settings.manage': 'Configurações da empresa',
  'subscription.manage': 'Gerenciar assinatura',
  'fiscal.manage': 'Configurações e documentos fiscais',
} as const;

export type PermissionKey = keyof typeof PERMISSIONS;
export const ALL_PERMISSIONS = Object.keys(PERMISSIONS) as PermissionKey[];

export type SystemRoleKey = 'owner' | 'admin' | 'manager' | 'cashier' | 'stockist' | 'finance' | 'driver' | 'seller' | 'waiter';

const without = (...keys: PermissionKey[]) => ALL_PERMISSIONS.filter((p) => !keys.includes(p));

export const SYSTEM_ROLES: Record<SystemRoleKey, { name: string; permissions: PermissionKey[] }> = {
  owner: { name: 'Proprietário', permissions: [...ALL_PERMISSIONS] },
  admin: { name: 'Administrador', permissions: without('subscription.manage', 'users.manage') },
  manager: {
    name: 'Gerente',
    permissions: [
      'dashboard.view', 'products.view', 'products.manage', 'customers.view', 'customers.manage',
      'suppliers.view', 'stock.view', 'stock.adjust', 'stock.inventory', 'stock.inventory.approve',
      'purchases.view', 'purchases.receive', 'sales.view', 'sales.create', 'sales.cancel', 'sales.return',
      'sales.discount.override', 'sales.credit.override', 'orders.view', 'orders.manage', 'deliveries.manage', 'field.manage', 'tabs.operate', 'tabs.cancel_item', 'cash.operate', 'cash.manage', 'cash.view_all',
      'cash.review', 'reports.view',
    ],
  },
  cashier: {
    name: 'Caixa',
    permissions: ['products.view', 'customers.view', 'stock.view', 'sales.view', 'sales.create', 'orders.view', 'orders.manage', 'tabs.operate', 'cash.operate'],
  },
  stockist: {
    name: 'Estoquista',
    permissions: [
      'products.view', 'suppliers.view', 'stock.view', 'stock.adjust', 'stock.inventory',
      'purchases.view', 'purchases.receive', 'orders.view', 'orders.manage',
    ],
  },
  finance: {
    name: 'Financeiro',
    permissions: [
      'dashboard.view', 'customers.view', 'suppliers.view', 'purchases.view', 'sales.view',
      'cash.view_all', 'cash.review', 'finance.view', 'finance.manage', 'finance.transfer',
      'reports.view', 'reports.financial',
    ],
  },
  driver: {
    name: 'Entregador',
    permissions: ['deliveries.driver'],
  },
  seller: {
    name: 'Vendedor externo',
    permissions: ['field.sell'],
  },
  waiter: {
    name: 'Garçom',
    permissions: ['products.view', 'tabs.operate'],
  },
};
