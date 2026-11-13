/** Central de ajuda: artigos curtos, no vocabulário da tela. */
export interface HelpArticle { slug: string; category: string; title: string; summary: string; steps?: string[]; tips?: string[]; link?: { href: string; label: string } }

export const HELP: HelpArticle[] = [
  {
    slug: 'comecar', category: 'Primeiros passos', title: 'Como começar a usar o sistema',
    summary: 'O caminho mais curto do cadastro à primeira venda.',
    steps: [
      'Em Configurações › Empresa, complete CNPJ e endereço (o CNPJ preenche os dados sozinho).',
      'Cadastre os produtos em Produtos — um a um ou pelo botão Importar, com a planilha modelo.',
      'Dê entrada no estoque: lance uma compra recebida em Compras ou um ajuste de entrada em Estoque.',
      'Abra o caixa em Caixa e faça a primeira venda no PDV.',
    ],
    tips: ['O cartão "Primeiros passos" no Painel mostra o que falta e some quando tudo estiver pronto.'],
    link: { href: '/dashboard', label: 'Ver primeiros passos' },
  },
  {
    slug: 'embalagens', category: 'Produtos e estoque', title: 'Caixas, fardos e unidades (embalagens)',
    summary: 'O estoque é contado na unidade base; compra e venda podem usar embalagens.',
    steps: [
      'No cadastro do produto, defina a unidade base (ex.: UN).',
      'Em Embalagens, adicione as embalagens com o fator: 1 CX = 24 UN, 1 FD = 12 UN.',
      'Marque se a embalagem serve para compra, para venda ou ambas. Cada uma pode ter preço e código de barras próprios.',
    ],
    tips: ['Vender 1 CX baixa 24 UN do estoque automaticamente.', 'A unidade base não pode mudar depois que houver movimentação.'],
    link: { href: '/produtos', label: 'Abrir Produtos' },
  },
  {
    slug: 'importar-planilha', category: 'Produtos e estoque', title: 'Importar produtos ou clientes por planilha',
    summary: 'Use o Excel para cadastrar ou atualizar muitos itens de uma vez.',
    steps: [
      'Em Produtos (ou Clientes), clique em Importar e baixe o modelo em Excel.',
      'Preencha uma linha por item, sem mudar os nomes das colunas.',
      'Envie o arquivo (.xlsx ou .csv). O resultado mostra o que foi criado, atualizado e o erro de cada linha.',
    ],
    tips: ['Produtos são identificados pelo SKU; clientes, pelo CPF/CNPJ. Reimportar atualiza em vez de duplicar.', 'Dica: exporte em Excel, ajuste e importe a mesma planilha.', 'Colunas vazias não apagam dados que já existem.'],
    link: { href: '/produtos', label: 'Abrir Produtos' },
  },
  {
    slug: 'fotos', category: 'Produtos e estoque', title: 'Fotos dos produtos',
    summary: 'A foto aparece na lista de produtos e no catálogo do link de pedidos.',
    steps: ['Abra o produto e clique em Adicionar foto.', 'No celular, dá para tirar a foto na hora.', 'A imagem é reduzida antes de enviar — não precisa editar antes.'],
    link: { href: '/produtos', label: 'Abrir Produtos' },
  },
  {
    slug: 'pdv', category: 'Vendas e caixa', title: 'Vender no PDV (frente de caixa)',
    summary: 'Venda rápida com leitor, câmera ou busca por nome.',
    steps: [
      'Abra o caixa antes de vender.',
      'Leia o código de barras (leitor USB ou botão da câmera) ou digite parte do nome. Use 3*código para lançar 3 unidades.',
      'F4 identifica o cliente, F6 aplica desconto, F8 abre os pagamentos e F10 finaliza.',
    ],
    tips: ['Em notebooks, as teclas F podem exigir a tecla Fn.', 'Os atalhos podem ser trocados em Configurações › Operação e PDV.'],
    link: { href: '/pdv', label: 'Abrir o PDV' },
  },
  {
    slug: 'caixa', category: 'Vendas e caixa', title: 'Abrir, sangrar e fechar o caixa',
    summary: 'Controle do dinheiro por operador, com conferência no fechamento.',
    steps: [
      'Em Caixa, informe o valor inicial (troco) e abra a sessão.',
      'Durante o dia, registre sangrias (retiradas) e suprimentos.',
      'No fechamento, conte o dinheiro e informe o valor. O sistema mostra a diferença, que fica registrada.',
    ],
    link: { href: '/caixa', label: 'Abrir Caixa' },
  },
  {
    slug: 'maquininha', category: 'Pagamentos', title: 'Maquininha integrada ao PDV (Mercado Pago Point)',
    summary: 'O valor vai direto para a maquininha e a venda só fecha quando o pagamento é aprovado.',
    steps: [
      'Em Configurações › Integrações › Maquininha, clique em Conectar com Mercado Pago, entre na sua conta, autorize e escolha a maquininha.',
      'No PDV (F8), escolha Débito ou Crédito, informe as parcelas e clique em Cobrar na maquininha.',
      'Quando o cliente pagar, o pagamento entra aprovado, com a bandeira; finalize a venda (F10).',
    ],
    tips: ['Com outra maquininha, use a modalidade Registro manual e informe os dados do comprovante.'],
    link: { href: '/configuracoes?tab=integracoes', label: 'Abrir Integrações' },
  },
  {
    slug: 'pix', category: 'Pagamentos', title: 'Receber Pix e boleto com baixa automática',
    summary: 'Com a sua conta Asaas, a venda e o título se confirmam sozinhos quando o cliente paga.',
    steps: [
      'Crie (ou use) sua conta no Asaas, cadastre uma chave Pix e gere uma chave de API.',
      'Em Configurações › Integrações, cole a chave e clique em Validar e conectar.',
      'No Asaas, crie o webhook com a URL e o token mostrados no cartão (eventos de Cobranças, v3, sequencial).',
      'No PDV, escolha Pix integrado: o QR Code aparece e a venda confirma ao pagar. No financeiro, gere boleto com Pix em contas a receber.',
    ],
    tips: ['O Asaas exige CPF/CNPJ de quem paga: identifique o cliente ou cadastre o CNPJ da empresa.'],
    link: { href: '/configuracoes?tab=integracoes', label: 'Abrir Integrações' },
  },
  {
    slug: 'pedidos', category: 'Pedidos', title: 'Central de pedidos (WhatsApp, telefone e link)',
    summary: 'Todos os pedidos num quadro, do recebimento à entrega.',
    steps: [
      'Lance pedidos do WhatsApp/telefone em Novo pedido, ou ative o link de pedidos para o cliente pedir sozinho.',
      'Confirmar o pedido reserva o estoque. Depois: Em separação → Saiu para entrega → Finalizar (vira venda).',
      'Pedidos ainda não despachados podem ser editados; o motivo fica no histórico.',
    ],
    link: { href: '/pedidos', label: 'Abrir Central de pedidos' },
  },
  {
    slug: 'whatsapp-oficial', category: 'Pedidos', title: 'WhatsApp oficial: conversas e aviso de status',
    summary: 'Receba e responda clientes pela Central de pedidos e avise a situação do pedido automaticamente, pelo número da empresa.',
    steps: [
      'Em Configurações › Integrações › WhatsApp oficial, siga o passo a passo da Meta e cole o ID do número, o token permanente e a chave secreta do app.',
      'Copie a URL e o token de verificação para o webhook do app na Meta e assine o campo messages.',
      'Na Central de pedidos, o botão WhatsApp mostra as conversas; use Lançar pedido para transformar a conversa em pedido.',
      'Para avisar fora das 24 h da última mensagem do cliente, cadastre um modelo aprovado (categoria Utilidade, 3 variáveis) e ligue o aviso automático.',
    ],
    tips: ['Responder em texto livre só é permitido até 24 h depois da última mensagem do cliente: é regra do WhatsApp, não do sistema.'],
    link: { href: '/configuracoes?tab=integracoes', label: 'Abrir Integrações' },
  },
  {
    slug: 'ifood', category: 'Pedidos', title: 'Pedidos do iFood direto na central',
    summary: 'Os pedidos do iFood entram sozinhos, já confirmados, e o iFood é avisado quando o pedido sai ou é cancelado.',
    steps: [
      'No Portal do Parceiro do iFood, autorize o aplicativo DistribuiFlow para a sua loja.',
      'Em Configurações › Integrações › iFood, cole o ID da loja.',
      'No cardápio do iFood, preencha o código PDV de cada item com o SKU do produto (ou use o EAN).',
      'Se um item não for reconhecido, o pedido aparece em Integrações › iFood: escolha o produto ao lado do item. O vínculo fica memorizado e o pedido entra na central.',
    ],
    link: { href: '/configuracoes?tab=integracoes', label: 'Abrir Integrações' },
  },
  {
    slug: 'entregas', category: 'Pedidos', title: 'Entregas, rotas e acerto do entregador',
    summary: 'Junte os pedidos confirmados numa rota, acompanhe as entregas ao vivo e faça o acerto na volta.',
    steps: [
      'Cadastre cada entregador em Usuários com o perfil Entregador: ele entra pelo celular e vê só as próprias entregas.',
      'Em Entregas › Montar rota, marque os pedidos (agrupados por bairro), escolha o entregador e monte a rota.',
      'Ajuste a ordem das paradas, imprima o romaneio (carga somada e paradas) e clique em Dar saída.',
      'Na rua, o entregador abre o mapa, liga ou chama no WhatsApp e marca cada parada: Entregue (como o cliente pagou) ou Não entregue (motivo).',
      'Na volta, com seu caixa aberto, abra a rota e faça o acerto: informe o dinheiro entregue; cada entrega vira venda e os não entregues voltam para a fila.',
    ],
    tips: ['A diferença de dinheiro (falta ou sobra) fica registrada na rota.'],
    link: { href: '/entregas', label: 'Abrir Entregas' },
  },
  {
    slug: 'notas', category: 'Notas fiscais', title: 'Emitir NFC-e e NF-e',
    summary: 'Emissão pela Focus NFe, com a tributação definida pelo seu contador.',
    steps: [
      'Em Configurações › Fiscal, cadastre a empresa (certificado A1) ou conecte o token da sua conta Focus.',
      'Preencha a parametrização com o contador: natureza da operação, CFOP, origem e CST/CSOSN.',
      'Informe o NCM dos produtos. Teste em homologação e só depois passe para produção.',
      'Na venda, use Emitir NFC-e (consumidor) ou Emitir NF-e (empresa, com endereço completo).',
    ],
    tips: ['Notas de homologação não têm valor fiscal.'],
    link: { href: '/configuracoes?tab=fiscal', label: 'Abrir Fiscal' },
  },
  {
    slug: 'financeiro', category: 'Financeiro', title: 'Contas a pagar, a receber e conciliação',
    summary: 'Títulos, baixas e conferência com o extrato do banco.',
    steps: [
      'Vendas a prazo e compras geram contas automaticamente; lançamentos avulsos vão em Novo título.',
      'Registre o pagamento/recebimento (baixa) informando a conta financeira.',
      'Em Conciliação bancária, importe o extrato OFX do banco: o sistema associa os lançamentos iguais.',
    ],
    link: { href: '/financeiro', label: 'Abrir Financeiro' },
  },
  {
    slug: 'regua-cobranca', category: 'Financeiro', title: 'Régua de cobrança automática',
    summary: 'O sistema avisa os clientes antes e depois do vencimento, com link de Pix e boleto, e a baixa é automática.',
    steps: [
      'Em Configurações › Automações › Régua de cobrança, escolha quando avisar (ex.: 3 dias antes, no dia, 1 e 7 dias depois).',
      'Escolha os canais: e-mail e/ou WhatsApp oficial (para WhatsApp, cadastre o modelo aprovado de cobrança).',
      'Deixe ligado o link de pagamento: com o Asaas conectado, o aviso leva Pix e boleto e a baixa acontece sozinha.',
      'Opcional: bloqueie venda a prazo para quem atrasar mais de alguns dias.',
      'Para cobrar na hora, abra a conta a receber no Financeiro e clique em Enviar cobrança.',
    ],
    link: { href: '/configuracoes?tab=automacoes', label: 'Abrir Automações' },
  },
  {
    slug: 'automacoes', category: 'Relatórios', title: 'Resumo do dia e alerta de estoque por e-mail',
    summary: 'Receba todo dia as vendas de ontem e os produtos abaixo do mínimo.',
    steps: ['Em Configurações › Automações, ligue o resumo diário e/ou o alerta de estoque mínimo.', 'Escolha o horário de envio e, se quiser, e-mails extras.', 'Use Enviar teste para ver como fica.'],
    tips: ['Disponível no plano Business.'],
    link: { href: '/configuracoes?tab=automacoes', label: 'Abrir Automações' },
  },
  {
    slug: 'usuarios', category: 'Equipe e segurança', title: 'Usuários, permissões e verificação em duas etapas',
    summary: 'Cada pessoa com o próprio acesso e só o que precisa.',
    steps: [
      'Em Usuários, convide a pessoa e escolha o perfil (caixa, estoquista, financeiro…).',
      'No plano Pro ou Business, ajuste permissões individuais.',
      'Em Configurações › Segurança, ative a verificação em duas etapas (aplicativo autenticador).',
    ],
    link: { href: '/usuarios', label: 'Abrir Usuários' },
  },
  {
    slug: 'assinatura', category: 'Conta', title: 'Plano, assinatura e faturas',
    summary: 'Troque de plano e pague a mensalidade por Pix, boleto ou cartão.',
    steps: ['Em Configurações › Assinatura, compare os planos e troque quando quiser.', 'A fatura tem o botão Pagar; depois de pagar, use Já paguei para atualizar.'],
    tips: ['Em atraso, o aviso chega no 1º dia; após 10 dias o acesso fica só para consulta, sem perder dados.'],
    link: { href: '/configuracoes?tab=assinatura', label: 'Abrir Assinatura' },
  },
];
