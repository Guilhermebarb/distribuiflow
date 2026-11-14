/**
 * Dados do PRESTADOR do serviço DistribuiFlow e versão dos documentos legais.
 *
 * Enquanto `ready` for false, as páginas /termos, /privacidade e /tratamento-de-dados mostram
 * "Documento em finalização" (e uma prévia marcada como MINUTA em ?previa=1), e o cadastro
 * registra o aceite da versão-minuta. Preencha os campos e mude `ready` para true ao abrir o CNPJ,
 * e SEMPRE submeta os textos à revisão de um advogado antes de publicar.
 */
export const LEGAL = {
  ready: true,
  version: '2026-11-14',
  updatedAt: '14 de novembro de 2026',
  provider: {
    // Conforme o Comprovante de Inscrição e de Situação Cadastral (Receita Federal, 12/11/2026).
    legalName: '70.116.291 GUILHERME LIMA BARBOSA',
    tradeName: 'DistribuiFlow',
    document: '70.116.291/0001-63',
    address: 'Cond. Recanto da Serra, Rua 8, nº 10B, Apto 202, Nova Colina (Sobradinho), Brasília/DF, CEP 73.270-374',
    forumCity: 'Brasília/DF',
  },
  emails: {
    support: 'suporte@distribuiflow.tech',
    privacy: 'privacidade@distribuiflow.tech',
    billing: 'financeiro@distribuiflow.tech',
  },
  dpoName: 'Guilherme Lima Barbosa',
  site: 'https://app.distribuiflow.tech',
  /** Suboperadores (art. 39 da LGPD) — manter atualizado. */
  subprocessors: [
    { name: 'Hostinger', purpose: 'Hospedagem dos servidores, banco de dados, backups e e-mail', location: 'EUA (Boston)' },
    { name: 'Cloudflare', purpose: 'Proteção contra ataques, firewall e entrega do site e do sistema (o tráfego passa por ela criptografado)', location: 'Rede global; empresa sediada nos EUA' },
    { name: 'Backblaze', purpose: 'Cópia externa dos backups, criptografada antes do envio (o fornecedor não consegue ler o conteúdo)', location: 'EUA' },
    { name: 'Asaas Gestão Financeira', purpose: 'Cobranças Pix e boleto (quando a empresa cliente conectar a própria conta)', location: 'Brasil' },
    { name: 'Focus NFe', purpose: 'Emissão de documentos fiscais (quando contratada pela empresa cliente)', location: 'Brasil' },
    { name: 'BrasilAPI / ViaCEP', purpose: 'Consulta de dados públicos de CNPJ e CEP (somente o número consultado é enviado)', location: 'Brasil' },
    { name: 'Mercado Pago', purpose: 'Pagamentos na maquininha e cobranças (quando a empresa cliente conectar a própria conta)', location: 'Brasil' },
    { name: 'iFood', purpose: 'Recebimento de pedidos do aplicativo (quando a empresa cliente conectar a própria loja)', location: 'Brasil' },
    { name: 'Meta (WhatsApp Business)', purpose: 'Envio de mensagens a clientes finais (quando a empresa cliente conectar a própria conta)', location: 'EUA' },
    { name: 'Bluesoft Cosmos / Open Food Facts', purpose: 'Dados de produtos pelo código de barras (somente o código consultado é enviado; não recebe dados pessoais)', location: 'Brasil / França' },
    { name: 'Let’s Encrypt', purpose: 'Certificado HTTPS (não recebe dados pessoais)', location: 'EUA' },
  ],
};

export type LegalDoc = { title: string; intro: string; sections: { h: string; p: (string | string[])[] }[] };

const P = LEGAL.provider;
const E = LEGAL.emails;

export const TERMS: LegalDoc = {
  title: 'Termos de Uso',
  intro: `Estes Termos regulam o uso do DistribuiFlow, software de gestão (ERP) oferecido como serviço (SaaS) por ${P.legalName}, inscrita no CNPJ ${P.document}, com endereço em ${P.address} ("DistribuiFlow", "nós"). Ao criar uma conta ou usar o serviço, a empresa contratante ("Cliente") e seus usuários declaram ter lido e aceito estes Termos.`,
  sections: [
    { h: '1. O serviço', p: [
      'O DistribuiFlow oferece, pela internet, funcionalidades de gestão para distribuidoras: cadastros, estoque, compras, PDV, frente de caixa, central de pedidos, financeiro, relatórios e integrações, conforme o plano contratado.',
      'Funcionalidades que dependem de terceiros (emissão fiscal, cobranças Pix/boleto, consultas públicas) exigem contratação e configuração próprias pelo Cliente junto a esses fornecedores, que têm termos próprios.',
      'O sistema apoia a gestão, mas não substitui a escrituração contábil oficial nem o aconselhamento de contador. Regras e parâmetros tributários devem ser definidos e validados pelo contador do Cliente.',
    ] },
    { h: '2. Conta, usuários e segurança', p: [
      'O Cliente é responsável pelos usuários que cadastrar, pelos perfis e permissões que atribuir e pelo uso feito com as credenciais deles.',
      'Senhas são pessoais e intransferíveis. Recomendamos ativar a verificação em duas etapas; podemos exigi-la para perfis administrativos.',
      'O Cliente deve comunicar imediatamente qualquer suspeita de acesso indevido pelo e-mail ' + E.support + '.',
    ] },
    { h: '3. Planos, avaliação e pagamento', p: [
      'Novas contas podem iniciar com período de avaliação gratuito. Após esse período, o uso depende da contratação de um plano, com mensalidade e limites (como número de usuários) informados no momento da contratação.',
      'Os valores podem ser reajustados mediante aviso prévio de 30 dias. A falta de pagamento pode levar à suspensão do acesso, conforme a cláusula 7.',
    ] },
    { h: '4. Uso permitido', p: [
      'É proibido: usar o serviço para fins ilícitos; inserir dados de terceiros sem base legal; tentar acessar dados de outras empresas; realizar engenharia reversa, testes de invasão não autorizados ou sobrecarga intencional; revender o acesso sem autorização.',
      'O Cliente é responsável pela veracidade dos dados que cadastra, inclusive fiscais, e pelo cumprimento das obrigações legais da sua atividade (fiscais, consumeristas, sanitárias e regulatórias). Produtos com regulação especial (por exemplo, medicamentos, combustíveis e GLP) exigem rotinas específicas não incluídas no serviço padrão.',
    ] },
    { h: '5. Dados e privacidade', p: [
      'O tratamento de dados pessoais segue a nossa Política de Privacidade. Para os dados que o Cliente insere sobre seus próprios clientes, fornecedores e colaboradores, o Cliente é o controlador e o DistribuiFlow atua como operador, nos termos do Acordo de Tratamento de Dados, que integra estes Termos.',
      'Os dados de cada empresa são isolados logicamente e não são acessados por outras empresas. O DistribuiFlow só acessa dados operacionais do Cliente quando necessário para suporte solicitado, segurança ou cumprimento de obrigação legal, com registro em auditoria.',
    ] },
    { h: '6. Disponibilidade e suporte', p: [
      'Empregamos esforços razoáveis para manter o serviço disponível, com backups diários e monitoramento. Podem ocorrer interrupções para manutenção, preferencialmente fora do horário comercial, ou por falhas de terceiros (internet, hospedagem, órgãos fazendários, provedores de pagamento).',
      'O suporte é prestado pelo e-mail ' + E.support + ', em dias úteis, em horário comercial.',
    ] },
    { h: '7. Suspensão, cancelamento e exportação', p: [
      'O Cliente pode cancelar a qualquer momento. Em caso de inadimplência ou violação destes Termos, o acesso pode ser suspenso; durante a suspensão, os registros são preservados e o Cliente mantém acesso de consulta e exportação dos seus dados.',
      'Após o cancelamento, os dados permanecem disponíveis para exportação por 90 dias e depois são excluídos, salvo o que precisar ser mantido por obrigação legal ou para exercício de direitos, conforme a Política de Privacidade.',
    ] },
    { h: '8. Responsabilidade', p: [
      'O DistribuiFlow responde pelos danos diretos que causar por culpa comprovada, limitados ao valor pago pelo Cliente nos 12 meses anteriores ao evento. Não respondemos por lucros cessantes, por decisões tomadas com base em dados inseridos incorretamente, por indisponibilidade de serviços de terceiros ou por obrigações fiscais do Cliente.',
      'Nada nestes Termos limita direitos que não possam ser limitados por lei.',
    ] },
    { h: '9. Propriedade intelectual', p: [
      'O software, a marca e os materiais do DistribuiFlow pertencem a ' + P.legalName + '. O Cliente recebe licença de uso não exclusiva e intransferível durante a vigência da contratação. Os dados inseridos pelo Cliente pertencem ao Cliente.',
    ] },
    { h: '10. Alterações e foro', p: [
      'Podemos atualizar estes Termos; mudanças relevantes serão comunicadas com antecedência mínima de 15 dias pelo sistema ou por e-mail. O uso continuado após a vigência indica concordância.',
      `Aplica-se a legislação brasileira. Fica eleito o foro da comarca de ${P.forumCity}, ressalvado o foro do domicílio do consumidor quando aplicável.`,
    ] },
  ],
};

export const PRIVACY: LegalDoc = {
  title: 'Política de Privacidade',
  intro: `Esta Política explica como ${P.legalName} (CNPJ ${P.document}), responsável pelo DistribuiFlow, trata dados pessoais, em conformidade com a Lei Geral de Proteção de Dados (Lei 13.709/2018 — LGPD).`,
  sections: [
    { h: '1. Papéis de cada parte', p: [
      'Controlador: o DistribuiFlow é controlador dos dados das pessoas que usam o sistema (usuários) e dos dados de contratação e cobrança das empresas clientes.',
      'Operador: para os dados que cada empresa cliente insere sobre os próprios clientes, fornecedores e colaboradores, a empresa cliente é a controladora e o DistribuiFlow apenas os trata em nome dela, conforme o Acordo de Tratamento de Dados. Pedidos sobre esses dados devem ser feitos primeiro à empresa com quem o titular se relaciona.',
    ] },
    { h: '2. Dados que tratamos e para quê', p: [
      [
        'Cadastro e acesso: nome, e-mail, senha (armazenada apenas como hash irreversível), perfil e empresa — para criar e proteger a conta (execução de contrato).',
        'Segurança: endereço IP, navegador/dispositivo, datas de acesso, tentativas de login e registros de auditoria — para prevenir fraudes e incidentes (legítimo interesse e obrigação legal).',
        'Verificação em duas etapas: segredo do autenticador (cifrado) e códigos de recuperação (apenas hash) — para proteger a conta.',
        'Contratação e cobrança: dados da empresa cliente (razão social, CNPJ, endereço, contato) e histórico de faturas — para cobrar e cumprir obrigações fiscais (execução de contrato e obrigação legal).',
        'Atendimento: conteúdo das mensagens enviadas ao suporte — para responder e melhorar o serviço.',
      ],
      'Não vendemos dados pessoais, não usamos dados operacionais dos clientes para publicidade e não fazemos decisões automatizadas que produzam efeitos jurídicos sobre os titulares.',
    ] },
    { h: '3. Compartilhamento', p: [
      'Compartilhamos dados apenas com fornecedores necessários para prestar o serviço (suboperadores), sob obrigações de confidencialidade e segurança:',
      LEGAL.subprocessors.map((s) => `${s.name} — ${s.purpose} (${s.location}).`),
      'Também podemos compartilhar dados quando exigido por lei ou ordem de autoridade competente.',
      'Transferência internacional: os servidores e algumas das empresas acima ficam fora do Brasil (principalmente nos EUA). Essas transferências ocorrem apenas para prestar o serviço, com fornecedores que adotam garantias de proteção de dados compatíveis com a LGPD (cláusulas contratuais de proteção de dados), conexão criptografada e, no caso dos backups externos, criptografia com chave que fica somente conosco (arts. 33 a 36 da LGPD).',
    ] },
    { h: '4. Cookies', p: [
      'Usamos apenas cookies estritamente necessários: um cookie de sessão (protegido e inacessível a scripts) e um cookie de proteção contra falsificação de requisições. Preferências como tema e menu ficam salvas somente no seu navegador. Não usamos cookies de publicidade nem de rastreamento de terceiros.',
    ] },
    { h: '5. Segurança', p: [
      'Adotamos conexão criptografada (HTTPS), hash de senhas (Argon2id), verificação em duas etapas, isolamento de dados entre empresas, controle de permissões no servidor, registros de auditoria, limitação de tentativas, backups diários com teste de restauração e cópia externa criptografada, proteção contra ataques na borda da rede e acesso administrativo restrito. Nenhum sistema é totalmente imune a riscos; em caso de incidente relevante, comunicaremos os afetados e a ANPD conforme a lei.',
    ] },
    { h: '6. Retenção e exclusão', p: [
      [
        'Dados da conta: enquanto o contrato estiver ativo e por até 90 dias após o cancelamento (período de exportação).',
        'Registros de acesso: no mínimo 6 meses (Marco Civil da Internet, art. 15).',
        'Dados de cobrança e documentos fiscais: pelo prazo legal aplicável (em regra, 5 anos).',
        'Backups: sobrescritos automaticamente em até 14 dias após a exclusão dos dados de origem.',
      ],
    ] },
    { h: '7. Direitos do titular', p: [
      'Você pode solicitar: confirmação e acesso aos dados, correção, anonimização, bloqueio ou eliminação de dados desnecessários, portabilidade, informação sobre compartilhamentos, revogação de consentimento (quando aplicável) e revisão de decisões automatizadas.',
      `Envie seu pedido para ${E.privacy}. Responderemos em até 15 dias. Podemos solicitar informações para confirmar sua identidade. Você também pode reclamar à Autoridade Nacional de Proteção de Dados (ANPD).`,
    ] },
    { h: '8. Encarregado (DPO)', p: [
      `Encarregado pelo tratamento de dados: ${LEGAL.dpoName} — ${E.privacy}.`,
    ] },
    { h: '9. Alterações', p: [
      'Esta Política pode ser atualizada. A versão vigente e a data de atualização ficam sempre nesta página; mudanças relevantes serão comunicadas pelo sistema ou por e-mail.',
    ] },
  ],
};

export const DPA: LegalDoc = {
  title: 'Acordo de Tratamento de Dados',
  intro: `Este Acordo integra os Termos de Uso e regula o tratamento, por ${P.legalName} ("Operador"), dos dados pessoais que a empresa cliente ("Controladora") insere no DistribuiFlow sobre seus clientes, fornecedores, entregadores e colaboradores, nos termos dos arts. 37 a 41 da LGPD.`,
  sections: [
    { h: '1. Objeto e instruções', p: [
      'O Operador trata os dados exclusivamente para prestar as funcionalidades contratadas e conforme as instruções da Controladora, dadas pelo uso e pelas configurações do sistema. O Operador não usa esses dados para finalidade própria.',
      'A Controladora é responsável por ter base legal para os dados que insere, por informar os titulares e por atender os pedidos deles, com o apoio do Operador quando necessário.',
    ] },
    { h: '2. Confidencialidade e acesso', p: [
      'Apenas pessoas autorizadas e sujeitas a confidencialidade acessam os dados, e somente quando necessário (suporte solicitado, segurança, obrigação legal), com registro em auditoria.',
    ] },
    { h: '3. Segurança', p: [
      'O Operador mantém as medidas técnicas e administrativas descritas na Política de Privacidade, incluindo isolamento por empresa, criptografia em trânsito, controle de permissões, auditoria e backups.',
    ] },
    { h: '4. Suboperadores', p: [
      'A Controladora autoriza a contratação dos suboperadores listados na Política de Privacidade. O Operador informará com antecedência a inclusão de novos suboperadores, e a Controladora poderá se opor de forma fundamentada.',
      'Integrações que a própria Controladora contrata e conecta (por exemplo, sua conta de pagamentos ou de emissão fiscal) são relações diretas entre ela e esses fornecedores.',
    ] },
    { h: '5. Incidentes', p: [
      'O Operador comunicará à Controladora, sem demora indevida, incidente de segurança que possa acarretar risco ou dano relevante aos titulares, com as informações disponíveis para que ela cumpra suas obrigações perante a ANPD e os titulares.',
    ] },
    { h: '6. Direitos dos titulares e auditoria', p: [
      'O sistema oferece ferramentas para consultar, corrigir, exportar e inativar dados. O Operador auxiliará a Controladora em pedidos que não possam ser atendidos pelas ferramentas e disponibilizará informações razoáveis para demonstrar a conformidade.',
    ] },
    { h: '7. Término', p: [
      'Encerrado o contrato, os dados ficam disponíveis para exportação por 90 dias e depois são eliminados, inclusive dos backups no ciclo de retenção, salvo obrigação legal de guarda.',
    ] },
  ],
};
