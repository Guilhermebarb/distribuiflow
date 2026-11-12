# Relatório de testes

**Execução de referência:** 12/11/2026, Windows 11, Node.js 24.17, **PostgreSQL 17.11 real** (instalação local, pool de 10 conexões).

| Suíte | Banco | Resultado |
|---|---|---|
| API — integração ponta a ponta (6 arquivos) | PostgreSQL 17.11 real | **68 / 68 passaram** (32,5 s) |
| API — mesma suíte | PGlite em memória (conexão única) | 68 / 68 passaram |
| Concorrência (`concurrency.spec.ts`) | PostgreSQL 17.11 real | 5 / 5 passaram **em 3 execuções consecutivas** |
| Pacote compartilhado (`node:test`) | — | 3 / 3 passaram |
| Typecheck API e Web | — | sem erros |
| Build de produção (Next.js, inclusive modo standalone do Docker) | — | sem erros |

Comandos:
```bash
TEST_DATABASE_URL=postgresql://usuario:senha@localhost:5432/distribuiflow_test npm test -w @distribuiflow/api
npm test -w @distribuiflow/shared
```

## Como os testes funcionam
- Os testes sobem a aplicação NestJS real (guards, validação, filtros) e fazem chamadas HTTP com Supertest. Só os serviços externos são simulados.
- Cada cenário cria a própria empresa: os testes não dependem de ordem nem de banco limpo, e por isso também verificam o isolamento entre empresas.
- Serviços externos simulados: consulta CNPJ/CEP (respostas fixas, falha e timeout), transporte SMTP e provedor fiscal (falha de comunicação). O webhook Pix usa assinatura HMAC real.

## Cobertura dos requisitos obrigatórios (seção 23 da especificação)

| Requisito | Teste(s) |
|---|---|
| Isolamento de dados entre empresas | MVP passo 18 (leitura e escrita por ID direto), pedidos, conciliação, admin da plataforma |
| Permissões por perfil | caixa, estoquista, financeiro, permissões individuais, sem escalonamento de privilégio, limite do plano |
| Conversão de caixas para unidades | MVP passos 5–12 (10 CX = 240 UN; −2 CX −5 UN = 187), pacote compartilhado |
| Estoque insuficiente | venda bloqueada sem gravar nada; reserva de pedidos |
| Vendas simultâneas | 3 e 20 vendas paralelas; idempotência paralela; confirmações paralelas de pedidos |
| Cancelamento de vendas | estorno de estoque, dinheiro e cartão; não cancela duas vezes |
| Devolução de mercadorias | devolução parcial, abatimento do crediário, limite do vendido |
| Recebimento parcial de compras | parcial + bloqueio acima do pedido; 5 recebimentos simultâneos |
| Pagamento misto | MVP (Pix + dinheiro com troco + débito + a prazo) |
| Pagamento parcial | recusa sem prazo; a prazo exige cliente e respeita limite; parcelas sem perda de centavos |
| Webhooks Pix duplicados | assinatura inválida, evento duplicado, reenvio, valor divergente, reuso de cobrança |
| Fechamento de caixa / sangrias / diferenças | sangria acima do saldo, sangria com transferência, suprimento, diferença no fechamento e relatório |
| Contas parceladas | 3 parcelas (333,33 / 333,33 / 333,34) |
| Estornos | estoque (uma vez só), baixa financeira |
| Transferências entre contas | não alteram receita nem recebido |
| Histórico de auditoria | ações críticas registradas |
| Falhas de serviços externos | provedor fiscal fora do ar, CNPJ/CEP indisponível com fallback, SMTP com erro |

## Lista completa (execução no PostgreSQL real)

**business-rules.spec.ts (30)**
importação de NF-e valida destinatário e duplicidade · sanidade do helper · caixa não acessa financeiro, usuários nem ajuste de estoque · estoquista não vende nem vê financeiro; financeiro não opera PDV · permissões individuais na criação e edição do usuário · limite de usuários do plano é respeitado · requisição sem sessão é rejeitada e CSRF é exigido em cookie · impede venda com estoque insuficiente e não grava nada · vendas simultâneas não vendem além do saldo · idempotência: mesma chave não baixa estoque duas vezes · ajuste exige justificativa; estorno não apaga o histórico · inventário: divergência só ajusta após aprovação · produto com movimentação não pode ser excluído · recebimento parcial e bloqueio de recebimento acima do pedido · pagamento parcial sem prazo é recusado; a prazo exige cliente e respeita limite · venda a prazo parcelada não aumenta saldo bancário antes do recebimento · desconto acima do limite exige permissão específica · cancelamento estorna estoque, dinheiro e cartão sem apagar a venda · devolução parcial: retorna estoque, reduz crediário e impede devolver mais que o vendido · cobrança só vira pagamento após webhook assinado; duplicado não duplica receita · webhook com valor divergente é rejeitado · sangria, suprimento e diferença de caixa no fechamento · não permite dois caixas abertos no mesmo terminal · contas parceladas, baixa parcial com juros, estorno e transferência · bloqueia conta após tentativas excessivas · recuperação de senha por token temporário de uso único · operações críticas ficam no histórico de auditoria · empresa suspensa mantém leitura e bloqueia escrita · administrador da plataforma não acessa dados operacionais das empresas · falha de comunicação com provedor fiscal mantém documento pendente

**concurrency.spec.ts (5)**
20 vendas simultâneas de 5 un com 48 em estoque: exatamente 9 passam, nunca negativo · mesma chave de idempotência enviada 5 vezes ao mesmo tempo gera UMA venda · confirmações simultâneas de pedidos disputando estoque não reservam além do disponível · 5 recebimentos simultâneos de 4 CX num pedido de 10 CX: só 2 entram · 5 baixas simultâneas de 40 num título de 100: só 2 passam, saldo da conta consistente

**mvp-flow.spec.ts (12)**: os 18 passos do critério de aceitação do MVP (seção 26), da criação da empresa à verificação de isolamento.

**orders.spec.ts (7)**
pedido do WhatsApp: confirmar reserva estoque e o PDV não vende o reservado · cancelamento libera a reserva · pedido de app pago no aplicativo gera valor a receber e bloqueia duplicidade · busca cliente pelo telefone e relatório por canal · permissões e isolamento · link público desativado por padrão / catálogo sem custo · pedido pelo link com pedido mínimo e anti-robô

**integrations.spec.ts (9)**
OFX 1.x (SGML) · OFX 2.x (XML) · rejeita não-OFX · importação com conciliação automática e sem duplicar · conciliação manual, divergência, ignorar e registrar · desfazer protegido e isolamento · CNPJ sem quadro societário e com cache · CNPJ inválido/inexistente/serviço fora · CEP com fallback

**unit.spec.ts (5)**
parcelamento sem perda de centavos · CPF/CNPJ e máscara · CSV com proteção contra injeção · SMTP · provedor de e-mail desconhecido

## Bugs encontrados pelos testes e corrigidos
1. **XML de NF-e perdia zeros à esquerda** do CNPJ e do EAN (parser convertia em número).
2. **Despesas sem categoria ficavam fora do DRE** (`NOT IN` com NULL no SQL).
3. **Prepared statements em conflito** no banco local PGlite (resolvido com `pgbouncer=true` na URL local).
4. **Travamento ao verificar o plano dentro de transação** (consulta em outra conexão com pool de 1).

## Não coberto por testes automatizados
- **Interface web:** as telas foram verificadas manualmente no navegador (login, dashboard, PDV com Pix, central de pedidos, link público em tela de celular, conciliação, permissões), mas não há testes automatizados de interface (E2E com Playwright é uma [pendência](pendencias.md)).
- **Imagens Docker:** o build standalone do Next foi verificado localmente, mas `docker compose up` **não foi executado** neste ambiente (sem Docker). O CI constrói as imagens a cada push.
- **Scripts de backup/restauração:** escritos para Linux com Docker, ainda não executados.
- Testes de carga e de segurança (pentest) externos.
