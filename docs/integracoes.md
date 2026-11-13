# Integrações

Resumo do que está **pronto**, do que roda em **modo de teste** e do que **falta para produção**.

| Integração | Situação | Para produção |
|---|---|---|
| Consulta CNPJ (BrasilAPI / Receita) | ✅ Pronta | Nada. Opcional: provedor pago com SLA |
| Consulta CEP (ViaCEP + BrasilAPI) | ✅ Pronta | Nada |
| Extrato bancário OFX / conciliação | ✅ Pronta | Nada (exportar OFX no internet banking) |
| E-mail transacional (SMTP) | ✅ Pronta | Conta SMTP + domínio com SPF/DKIM |
| WhatsApp por link (`wa.me`) | ✅ Pronta | Nada |
| Link público de pedidos | ✅ Pronto | Sistema publicado com domínio e HTTPS |
| Pix e boleto (Asaas, conta de cada empresa) | ✅ Pronta (testada com API simulada) | Cada empresa conecta a própria chave Asaas e cadastra o webhook |
| Pix sandbox da plataforma | 🟡 Fallback de testes | Usado só quando a empresa não conectou o Asaas |
| Emissão fiscal NF-e/NFC-e (Focus NFe) | ✅ Pronta (testada com API simulada) | Conta Focus, CNPJ, certificado A1, CSC, parametrização do contador e homologação |
| Maquininha integrada (Mercado Pago Point) | ✅ Pronta (testada com API simulada) | Cada empresa: maquininha Point Smart + Access Token da aplicação no Mercado Pago |
| WhatsApp oficial (Cloud API da Meta) | ✅ Pronta (testada com API simulada) | Cada empresa: app da Meta, número no WhatsApp Business Platform, token permanente e modelo aprovado |
| iFood (pedidos automáticos) | ✅ Pronta (testada com API simulada) | Plataforma: CNPJ, aplicativo centralizado no iFood Developer e homologação. Depois, cada loja autoriza o app |
| Armazenamento S3 / Redis-BullMQ | ⚪ Reservado | Implementar quando houver upload de arquivos / filas |

---

## Consulta de CNPJ e CEP
- `GET /api/lookup/cnpj/:cnpj` e `GET /api/lookup/cep/:cep` (públicas, limitadas por IP: 20 e 40 por minuto).
- CNPJ: BrasilAPI (dados públicos da Receita). **Só dados da empresa** são repassados: o quadro societário é descartado (LGPD).
- CEP: ViaCEP, com fallback automático para BrasilAPI.
- Cache em memória por 24h, timeout de 4–6s. Se o serviço estiver fora do ar, o cadastro continua manual (código `LOOKUP_UNAVAILABLE`).
- `LOOKUP_PROVIDER=off` desativa as consultas.
- Dado enviado ao serviço externo: apenas o CNPJ ou CEP consultado.

## Conciliação bancária (OFX)
- Formatos OFX 1.x (SGML) e 2.x (XML); vírgula decimal, fuso horário e Windows-1252 suportados.
- Duplicidade impedida por `FITID` único por conta.
- Associação automática apenas com **um** candidato (mesmo valor, até 3 dias de diferença); os demais casos ficam para decisão manual.
- Ações por linha: conciliar (exige mesmo valor), registrar (cria título já baixado: despesa/receita com categoria), ignorar (com motivo). Tudo auditado.
- Limitação: um lançamento do banco conciliado com vários movimentos (lote de cartão) ainda não é suportado.

## E-mail
- `MAIL_PROVIDER=log` (padrão): não envia nada; registra no log (conteúdo só em `development`).
- `MAIL_PROVIDER=smtp`: `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_SECURE`, `MAIL_FROM`. Funciona com Resend, SendGrid, Amazon SES, Mailgun, Google Workspace, Locaweb etc.
- Uso atual: link de redefinição de senha (expira em 30 min, uso único).
- Configure SPF, DKIM e DMARC no domínio do `MAIL_FROM` para não cair em spam.

## WhatsApp (sem API)
Botões abrem `https://wa.me/55<telefone>?text=<mensagem>` no WhatsApp do operador, com o resumo do pedido, o aviso de saída para entrega ou o aviso do cliente para a loja. **Nada é enviado automaticamente.** Continua sendo o caminho de quem não conectou o WhatsApp oficial.

## WhatsApp oficial (Cloud API da Meta) — número de cada empresa
- Configurações › Integrações › WhatsApp oficial: ID do número, token permanente de usuário do sistema e chave secreta do app (cifrados com AES-256-GCM). A conexão é validada em `GET /{phone_number_id}`.
- Webhook por empresa: `GET/POST /api/webhooks/whatsapp/:webhookId`. O GET devolve o `hub.challenge` quando o token de verificação confere; o POST exige `X-Hub-Signature-256` (HMAC-SHA256 do corpo com a chave secreta do app) e só aceita eventos do `phone_number_id` conectado. Mensagens deduplicadas pelo `wamid`; status (enviada/entregue/lida/falhou) só avançam.
- Central de pedidos › WhatsApp: conversas (cliente reconhecido pelo celular), resposta em texto livre só até 24 h após a última mensagem do cliente (regra da Meta) e botão Lançar pedido.
- Aviso de status do pedido: texto livre dentro da janela; fora dela, modelo aprovado com 3 variáveis no corpo ({{1}} nome, {{2}} número do pedido, {{3}} situação). Com o aviso automático ligado, vai a cada mudança de status; falha no envio nunca bloqueia o pedido.
- Envio: `POST https://graph.facebook.com/v27.0/{phone_number_id}/messages`. Conversas são cobradas pela Meta na conta da empresa.

## Maquininha integrada (Mercado Pago Point) — conta de cada empresa
- Configurações › Integrações › Maquininha: Access Token (produção ou `TEST-`), escolha do terminal (o sistema o coloca em modo PDV via `PATCH /terminals/v1/setup`).
- PDV: `POST /api/payments/card/charges` cria uma order `type: point` (`POST /v1/orders`, `X-Idempotency-Key` = id interno) e o valor aparece na maquininha. A tela consulta `GET /v1/orders/{id}` a cada 2 s; a venda só aceita o pagamento com status `processed` (vira CONFIRMED, origem PROVIDER) e ele não pode ser usado em duas vendas. Taxa e prazo de repasse vêm da forma de pagamento.
- Webhook opcional `POST /api/webhooks/mercadopago/:webhookId`: se a chave secreta foi cadastrada, confere `x-signature` (HMAC-SHA256 de `id:<data.id>;request-id:<x-request-id>;ts:<ts>;`). O webhook nunca é a fonte da verdade: o sistema sempre reconsulta a order. **Formato da assinatura conferido no SDK/documentação de memória — validar com o primeiro webhook real** (sem a chave cadastrada, nada é rejeitado e o PDV continua confirmando pela consulta).
- Credenciais de teste: botões Simular aprovação/recusa (`POST /v1/orders/{id}/events`).
- Estorno de venda paga na maquininha: registrado no financeiro; a devolução ao cartão é feita no app/terminal do Mercado Pago.

## Asaas (Pix e boleto) — conta de cada empresa
- Cada distribuidora conecta a **própria** conta em *Configurações › Integrações*: escolhe o ambiente (sandbox `$aact_hmlg_…` ou produção `$aact_prod_…`) e cola a chave de API. A chave é validada (`GET /v3/customers?limit=1`), cifrada com AES-256-GCM (`MFA_ENCRYPTION_KEY`) e nunca volta para a tela nem para a auditoria.
- Ao conectar, o sistema gera para a empresa uma **URL de webhook** (`/api/webhooks/asaas/<id>`) e um **token** (24 bytes aleatórios, cifrado). A empresa cadastra os dois no Asaas (*Integrações › Webhooks*, eventos de cobrança, API v3, envio sequencial). O webhook só é aceito com o cabeçalho `asaas-access-token` correto (comparação em tempo constante), e um webhook autêntico de uma empresa nunca altera cobrança de outra.
- **PDV:** com o Asaas conectado, "Gerar cobrança Pix" cria a cobrança `billingType=PIX` no Asaas e mostra o QR Code e o copia-e-cola. Pagador: o cliente da venda (com CPF/CNPJ) ou, no balcão, "Consumidor final" com o CNPJ da própria empresa (o Asaas exige documento do pagador).
- **Contas a receber:** no detalhe do título, "Gerar boleto com Pix" (cliente com CPF/CNPJ obrigatório). Não duplica: reaproveita a cobrança pendente. Pode ser cancelada.
- **Baixa automática:** `PAYMENT_RECEIVED`/`PAYMENT_CONFIRMED` confirmam a cobrança uma única vez (idempotência por id do evento e pela transição de status). Pix do PDV → entrada na conta vinculada ao Pix; boleto → baixa do título (juros/multa pagos a mais vão como juros), com a mesma conta. A tarifa (valor − `netValue`) é lançada como saída. `PAYMENT_OVERDUE` expira só Pix do PDV (boleto vencido segue pagável); `PAYMENT_DELETED` cancela; `PAYMENT_REFUNDED` de título marca a devolução e o estorno da baixa fica com o financeiro.
- **Sandbox do Asaas:** o botão "Simular pagamento (sandbox)" chama `POST /v3/sandbox/payment/{id}/confirm`; o Asaas envia o webhook real e a baixa acontece como em produção (funciona também no servidor publicado, sem dinheiro real).
- Não implementado: assinatura recorrente da mensalidade SaaS via Asaas da plataforma; cartão de crédito pelo Asaas; divisão (split).

## Assinaturas do DistribuiFlow (Asaas da plataforma)
- Conta Asaas **do DistribuiFlow**, separada das contas das distribuidoras. Configurada em *Painel da plataforma › Integrações* (chave cifrada; webhook próprio em `/api/webhooks/asaas-platform/<id>` com token).
- **Fim da avaliação:** a rotina (de hora em hora, com trava para uma instância só; botão "Executar rotina agora" no painel) cria a assinatura `POST /v3/subscriptions` com `billingType=UNDEFINED` (o cliente escolhe Pix, boleto ou cartão na fatura), `cycle=MONTHLY`, valor do plano e primeiro vencimento no fim da avaliação. A distribuidora também pode ativar antes em *Configurações › Assinatura*. Exige CNPJ ou CPF da empresa; sem ele, a avaliação vencida vira atraso e o proprietário recebe e-mail pedindo o documento.
- **Faturas:** chegam pelo webhook (`PAYMENT_CREATED/UPDATED/CONFIRMED/RECEIVED/OVERDUE/DELETED/REFUNDED`, só as que têm `payment.subscription` de uma empresa) e também são sincronizadas pela rotina (`GET /v3/subscriptions/{id}/payments`), caso um webhook se perca. Idempotência por id do evento; fatura paga não volta a ficar aberta por evento fora de ordem.
- **Atraso:** no 1º dia, e-mail com o link de pagamento (uma vez por fatura) e faixa no topo do sistema. A partir do **10º dia**, suspensão automática: somente consulta e exportação, dados preservados; continuam liberados *Assinatura* (pagar/atualizar) e o cadastro da empresa. Ao pagar, reativa sozinha e avisa por e-mail.
- **Troca de plano:** `PUT /v3/subscriptions/{id}` com o novo valor e `updatePendingPayments=true`. **Cancelamento** da empresa: `DELETE /v3/subscriptions/{id}`.
- **Não são cobradas:** empresas de demonstração e as marcadas como **isentas** no painel (botão "Isentar" na lista de empresas).
- **Troca de plano pela empresa** em *Configurações › Assinatura* (comparação dos planos; downgrade bloqueado se houver mais usuários ativos que o plano permite). **Sem plano** (painel da plataforma › Plano › "Sem plano"): a empresa fica só em consulta até escolher um plano; a assinatura no Asaas é removida e faturas em aberto são canceladas.
- **Recursos por plano** (conferidos no servidor): tabelas de preço e permissões por usuário; **integrações** (conectar Asaas e Focus, Pix/boleto pelo Asaas, nota pela Focus, importar e conciliar OFX — consultar o que já existe e receber webhooks nunca é bloqueado); **relatórios avançados** (margem bruta, despesas por categoria, vendas por cliente e por operador, compras por fornecedor, pedidos por canal, inadimplência). "Automações" fica reservado: ainda não há automação no sistema.

## Pix (sandbox da plataforma)
- Arquitetura: interface `PixProvider` (`apps/api/src/modules/payments/pix.provider.ts`) com `createCharge`, `verifySignature` e `refund`.
- Implementado: `SandboxPixProvider`, que gera payload marcado "SANDBOX-PIX|NAO-PAGAR" e assina webhooks com HMAC-SHA256 (`PIX_WEBHOOK_SECRET`).
- Webhook: `POST /api/webhooks/pix/:provider` com header `x-signature`. Garantias: assinatura verificada antes de qualquer efeito, evento idempotente, valor conferido, transição `PENDING→CONFIRMED` condicional, liquidação lançada uma vez só.
- A simulação de pagamento (`/payments/pix/charges/:id/simulate-payment`) é bloqueada em produção.
- Pix manual (operador informa) pode ser desativado por empresa (`pixManualAllowed=false`).
- **Para produção:** contratar um PSP (Asaas, Efí, Mercado Pago, Inter, Sicredi…), implementar `PixProvider` com a API dele, registrar a URL do webhook e configurar o segredo ou certificado (mTLS, conforme o PSP).

## Fiscal (NF-e / NFC-e) — Focus NFe
- Cada empresa conecta o **token da própria empresa** na Focus NFe em *Configurações › Fiscal* (homologação e produção têm tokens e endereços diferentes; autenticação HTTP Basic). O token é validado, cifrado e nunca exibido.
- **Parametrização do contador** (mesma tela): natureza da operação, CFOP da NFC-e e da NF-e, origem, CST/CSOSN do ICMS e, opcionalmente, CST de PIS/COFINS. O sistema **não** escolhe tributação: sem esses campos, sem CNPJ da empresa ou sem NCM nos produtos a emissão é bloqueada com a lista do que falta, e nada é enviado.
- **NFC-e** (síncrona): montada a partir da venda — itens com NCM/CEST/unidade/quantidade/preço, desconto total rateado entre os itens, formas de pagamento (dinheiro 01, crédito 03, débito 04, crédito loja 05, Pix 17, transferência 18) e CPF/CNPJ do cliente quando houver. **NF-e** (assíncrona): exige cliente com CPF/CNPJ e endereço completo; fica "Processando" e o botão "Consultar" busca a autorização.
- O documento usa o próprio id como `ref` na Focus: reenvio após falha de comunicação **não duplica** a nota. Venda com nota autorizada no mesmo ambiente não emite outra.
- Homologação nunca muda o `fiscalStatus` da venda; só documentos de produção mudam. DANFE e XML ficam linkados no detalhe da venda; cancelamento com justificativa (15–255 caracteres).
- Taxa de entrega: rateada entre os itens — NF-e como frete do emitente (`valor_frete`, modFrete 0); NFC-e como outras despesas (`valor_outras_despesas`, modFrete 9). Confirmar com o contador e validar em homologação.
- Ainda não suportado: tributação diferente por produto, devolução/CC-e/inutilização pela tela (a Focus oferece pelo painel dela), contingência offline.
- **Cadastro automático (conta da plataforma):** o administrador da plataforma salva o token da conta Focus do DistribuiFlow no *Painel da plataforma* (validado em `GET /v2/empresas`, cifrado). A partir daí, cada distribuidora, em *Configurações › Fiscal*, informa inscrição estadual, regime, NF-e/NFC-e, CSC/ID token e envia o certificado A1 com a senha. O sistema cria a empresa (`POST /v2/empresas`, sempre em `api.focusnfe.com.br`) ou atualiza (`PUT /v2/empresas/{id}`), guarda cifrados os tokens de homologação e produção devolvidos (se não vierem no cadastro, busca com `GET /v2/empresas/{id}`) e já conecta a emissão no ambiente escolhido. O **certificado e a senha nunca são gravados** no DistribuiFlow nem aparecem na auditoria; só a validade do certificado é guardada. Desconectar uma empresa cadastrada pela plataforma apenas desativa (a empresa continua na Focus, e religar não duplica). Pontos a confirmar com a Focus no primeiro uso real: qual token da conta tem acesso à API de Empresas e o preço por empresa.
- A distribuidora que já tem conta própria na Focus continua podendo colar o próprio token.
- Sem a Focus conectada, continua valendo o adaptador de teste abaixo.

### Adaptador de teste
- Interface `FiscalProvider` em `apps/api/src/modules/fiscal/fiscal.controller.ts`.
- Implementado: `TestFiscalProvider`, que **simula** autorização/rejeição (rejeita item sem NCM) e marca o documento com `isTest=true`, sem valor fiscal. **Nunca** altera o `fiscalStatus` da venda e é bloqueado com ambiente `PRODUCAO` ou `NODE_ENV=production`.
- Falha de comunicação com o provedor mantém o documento pendente, com o evento registrado.
- **Para emitir de verdade:** conta na Focus NFe, CNPJ e inscrição estadual, certificado A1 e CSC cadastrados na Focus (a Focus exige CNPJ real e certificado válido até em homologação), parametrização com o contador e testes em homologação de cada cenário antes de ativar a produção.
- Importação de XML de NF-e de fornecedor: valida estrutura, destinatário e associa itens. **Não** valida assinatura nem situação na SEFAZ.

## Link público de pedidos
- `GET /api/public/store/:slug` (catálogo) e `POST /api/public/store/:slug/orders` (pedido), ativados por empresa.
- Expõe apenas produtos com estoque disponível e preços de venda (sem custo nem saldo exato).
- Proteções: rate limit (8 pedidos/min por IP), campo invisível anti-robô, pedido mínimo, preços recalculados no servidor.
- Recomendação para produção: adicionar CAPTCHA (ex.: Cloudflare Turnstile) se houver abuso.

## iFood e outros apps de delivery
- Lançamento manual continua disponível para qualquer app (canal + número do pedido evita duplicidade). "Pago no aplicativo" gera conta a receber do intermediário (repasse).
- **iFood automático (Merchant API, aplicativo centralizado):** o painel da plataforma guarda clientId/clientSecret (cifrado); cada empresa informa o ID da loja em Configurações › Integrações e autoriza o app no Portal do Parceiro.
  - Polling a cada 30 s em `GET /events/v1.0/events:polling` com `x-polling-merchants` (lotes de 100). Eventos são gravados em `ifood_events` (chave = id do evento, duplicados ignorados) **antes** do ACK (`POST /events/v1.0/events/acknowledgment`, todos os eventos devolvidos).
  - PLC: busca `GET /order/v1.0/orders/{id}`, casa os itens pelo código PDV (= SKU) ou EAN, cria o pedido com os preços do iFood (taxa de entrega + taxas adicionais; cupons como desconto; pago online → "Pago no aplicativo") e confirma no iFood (`/confirm`, prazo de 8 min) quando a confirmação automática está ligada. Item sem vínculo → evento com erro, visível na tela, com botão Reprocessar.
  - CAN cancela o pedido local (sem devolver o cancelamento ao iFood); CFM confirma o local se ainda estiver novo.
  - Na central: Confirmar → `/confirm`; Saiu para entrega → `/readyToPickup` + `/dispatch` (entrega própria); Cancelar → `/requestCancellation` com o primeiro motivo de `/cancellationReasons`. Falhas viram anotação no histórico do pedido.
  - Variável `IFOOD_SCHEDULER=off` desliga o polling. Pendências de homologação: o iFood exige CNPJ, aplicativo de teste homologado (eventos e pedidos) e, para Food, vídeos do fluxo. A documentação do iFood mostra dois caminhos de polling (`/events/v1.0/events:polling` e `/order/v1.0/orders:polling`); usamos o do módulo de eventos, citado nos critérios de homologação — confirmar no teste com a loja de testes.
- Zé Delivery, Rappi, Aiqfome: verificar com cada plataforma a existência de API ou integrador antes de prometer a integração.

## Régua de cobrança (Configurações › Automações)
- Avisos automáticos por título a receber (cliente vinculado), nos dias escolhidos em relação ao vencimento (-7 a +30), uma vez por passo e canal (`collection_notices`, único por título/passo/canal).
- Canais: e-mail (resposta vai para o e-mail da empresa) e WhatsApp oficial — texto livre dentro da janela de 24 h; fora dela, modelo aprovado com 5 variáveis ({{1}} nome, {{2}} descrição, {{3}} valor, {{4}} vencimento, {{5}} link).
- Link de pagamento: reaproveita ou cria a cobrança do Asaas do título (fatura com Pix e boleto); a baixa continua pelo webhook. Sem CPF/CNPJ do cliente o aviso vai sem link.
- Rotina a cada 15 min (lock no banco), roda uma vez por dia por empresa a partir do horário escolhido. `COLLECTION_SCHEDULER=off` desliga.
- Bloqueio opcional: venda/pedido a prazo recusado (`CUSTOMER_OVERDUE`) se o cliente tem título vencido há mais de N dias; a permissão "liberar crédito" autoriza.
- Planos Pro e Business (recurso `integrations`). Envio manual pelo título em Financeiro › Contas a receber.
