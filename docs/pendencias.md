# Pendências conhecidas

Estado real em 12/11/2026. Nada aqui está implementado; o que está pronto está no [README](../README.md).

## Bloqueiam uso comercial pleno
| Item | Detalhe | Depende de |
|---|---|---|
| Emissão fiscal real | Integração Focus NFe pronta (NFC-e e NF-e), validada só contra API simulada. Ver [integrações](integracoes.md) | CNPJ, conta Focus, certificado A1, CSC, contador e homologação real |
| Pix e boleto reais | Integração Asaas por empresa pronta, validada só contra API simulada | Conta Asaas (sandbox para testar ponta a ponta) |
| Cobrança automática das assinaturas SaaS | Faturas são registradas manualmente no painel da plataforma | PSP + regras de inadimplência |
| Textos legais | Termos de Uso, Política de Privacidade e Acordo de Tratamento de Dados escritos (`apps/web/src/lib/legal.ts`), com aceite registrado (versão, data, IP). Ficam como "em finalização" até preencher razão social, CNPJ, endereço, foro e DPO e mudar `ready` para `true` | CNPJ + revisão de advogado |
| Backups fora do servidor e e-mail SMTP em produção | Sistema publicado em https://app.distribuiflow.tech (VPS Hostinger); backups ficam na própria VPS e o e-mail está em modo log | Bucket externo e conta SMTP |

## Segurança e operação
- *Row Level Security* no PostgreSQL como segunda camada de isolamento entre empresas (hoje garantida na aplicação e coberta por testes).
- Rastreamento de erros (Sentry ou similar) e métricas (Prometheus/OpenTelemetry).
- CAPTCHA no link público de pedidos e no cadastro, caso haja abuso.
- Verificação de força de senha contra senhas vazadas (HIBP) e expiração de sessão por inatividade.
- Revisão de dependências com `npm audit` (há avisos em dependências de desenvolvimento) e atualização periódica.
- Teste de restauração de backup executado de verdade num servidor (os scripts existem mas ainda não foram rodados).
- `docker compose up` validado num host com Docker (o CI constrói as imagens, mas não as executou).

## Funcionalidades
- **Arquivos:** upload de imagens de produto e de comprovantes (armazenamento S3); hoje a imagem é só por URL.
- **Excel:** importação `.xlsx` e exportação de relatórios em `.xlsx` (hoje: CSV, e PDF pela impressão do navegador).
- **Estoque:** lotes e validade (tabela preparada), vários depósitos e transferência entre filiais (tabela preparada), sugestão de compra por estoque mínimo.
- **Compras:** gerar o pedido de compra direto do XML da NF-e importado; crédito financeiro com fornecedor na devolução de compra.
- **Financeiro:** conciliação de um lançamento bancário com vários movimentos (depósito de lote de cartão); centro de custo com relatório; regras de desconto por cliente/grupo além da tabela de preços.
- **Pedidos:** editar itens de pedido já lançado (hoje: cancelar e relançar); integração automática do iFood; WhatsApp oficial (API Meta); gestão de entregadores e rotas.
- **PDV:** TEF/integração com maquininhas, impressora térmica dedicada (hoje via impressão do navegador), balança.
- **Plataforma:** onboarding guiado, central de ajuda, limites por plano além de usuários (unidades, volume).
- **Futuro previsto na especificação:** app de entregadores, roteirização, vasilhames, loja B2B completa, previsão de demanda/IA, funcionamento offline.

## Qualidade
- Testes E2E da interface (Playwright) para os fluxos críticos: login, PDV, fechamento de caixa e central de pedidos.
- Teste de carga (k6) do checkout e da central de pedidos.
- Acessibilidade: auditoria completa (WCAG) — hoje só o básico (rótulos, foco, navegação por teclado no PDV).

## Limitações conhecidas do ambiente de desenvolvimento
- Neste computador, o Windows (Controle de Aplicativo) bloqueou o PostgreSQL embutido via npm. O desenvolvimento usa PGlite (uma conexão); a validação de concorrência foi feita no PostgreSQL 17 instalado pelo winget (porta 5433).
