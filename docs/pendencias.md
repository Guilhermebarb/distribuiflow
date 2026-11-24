# Pendências conhecidas

Estado real em 24/11/2026. Nada aqui está implementado; o que está pronto está no [README](../README.md).

## Bloqueiam uso comercial pleno
| Item | Detalhe | Depende de |
|---|---|---|
| Emissão fiscal real | Integração Focus NFe pronta (NFC-e e NF-e), validada só contra API simulada. Ver [integrações](integracoes.md) | CNPJ, conta Focus, certificado A1, CSC, contador e homologação real |
| Pix e boleto reais | Integração Asaas por empresa pronta, validada só contra API simulada | Conta Asaas (sandbox para testar ponta a ponta) |
| Textos legais | Termos de Uso, Política de Privacidade e Acordo de Tratamento de Dados escritos (`apps/web/src/lib/legal.ts`), com aceite registrado (versão, data, IP). Ficam como "em finalização" até preencher razão social, CNPJ, endereço, foro e DPO e mudar `ready` para `true` | CNPJ + revisão de advogado |
| Backups fora do servidor e e-mail SMTP em produção | Sistema publicado em https://app.distribuiflow.tech (VPS Hostinger); backups ficam na própria VPS e o e-mail está em modo log | Bucket externo e conta SMTP |

## Segurança e operação
- Métricas de desempenho (tempo de resposta por rota, Prometheus/OpenTelemetry). Erros e disponibilidade já são monitorados (ver implantação › Monitoramento).
- CAPTCHA no link público de pedidos e no cadastro, caso haja abuso.
- Verificação de força de senha contra senhas vazadas (HIBP) e expiração de sessão por inatividade.
- Revisão de dependências com `npm audit` (há avisos em dependências de desenvolvimento) e atualização periódica.
- Teste de restauração de backup executado de verdade num servidor (os scripts existem mas ainda não foram rodados).
- `docker compose up` validado num host com Docker (o CI constrói as imagens, mas não as executou).
- Rotinas agendadas (cobrança 424242, monitor 424243, automações 424244, régua de cobrança 424245) pegam e soltam a trava `pg_advisory_lock` em consultas separadas; o Prisma pode usar conexões diferentes, e a trava pode ficar presa naquela conexão até ela fechar (rodadas puladas, sem erro). Corrigir com uma trava por tempo (linha com validade) ou conexão dedicada. As mensagens do teste grátis já não usam essa trava.
- Remover os dados de exemplo não impede, no mesmo segundo, uma entrada manual de estoque num produto de exemplo (as gravações de estoque não conferem se o produto está ativo).

## Funcionalidades
- **Arquivos:** comprovantes anexados a contas e vendas; armazenamento em S3 quando houver mais de um servidor (fotos de produto já existem, em disco).
- **Estoque:** sugestão de compra por estoque mínimo; transferência em duas etapas (envio e recebimento conferido); pedidos da Central saindo de outro depósito; inventário por lote.
- **Compras:** gerar o pedido de compra direto do XML da NF-e importado; crédito financeiro com fornecedor na devolução de compra.
- **Financeiro:** (régua de cobrança automática já entregue) conciliação de um lançamento bancário com vários movimentos (depósito de lote de cartão); centro de custo com relatório; regras de desconto por cliente/grupo além da tabela de preços.
- **Pedidos:** (entregas, rotas, acerto e comprovante com foto/assinatura já entregues; falta roteirização automática) mídia (imagens/áudios) nas conversas do WhatsApp; webhook do iFood (hoje polling a cada 30 s).
- **PDV:** outras maquininhas além da Point (Stone, Cielo, PagSeguro — TEF dedicado), estorno no cartão direto pelo sistema, balança. (Impressão direta em térmica por porta COM ou USB já existe; falta testar com os modelos mais comuns — Elgin i9, Bematech MP-4200, Epson TM-T20.)
- **Plataforma:** limites por plano além de usuários (unidades, volume); vídeos na central de ajuda.
- **Futuro previsto na especificação:** app de entregadores, roteirização, vasilhames, loja B2B completa, previsão de demanda/IA, funcionamento offline.

## Qualidade
- Testes E2E da interface (Playwright): login, PDV e fechamento de caixa já cobertos (`npm run e2e`, job `e2e` no CI); falta a central de pedidos.
- Teste de carga (k6) do checkout e da central de pedidos.
- Acessibilidade: auditoria completa (WCAG) — hoje só o básico (rótulos, foco, navegação por teclado no PDV).

## Limitações conhecidas do ambiente de desenvolvimento
- Neste computador, o Windows (Controle de Aplicativo) bloqueou o PostgreSQL embutido via npm. O desenvolvimento usa PGlite (uma conexão); a validação de concorrência foi feita no PostgreSQL 17 instalado pelo winget (porta 5433).
