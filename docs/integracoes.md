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
| Pix integrado | 🟡 Sandbox | Contrato com PSP + adaptador real |
| Emissão fiscal NF-e/NFC-e | 🟡 Adaptador de teste | Provedor fiscal, certificado A1, credenciamento, parametrização com contador, homologação |
| Boleto | ⚪ Não implementado | PSP (ex.: Asaas) |
| iFood (pedidos automáticos) | ⚪ Não implementado | Credenciais do portal de desenvolvedores + homologação |
| WhatsApp oficial (API Meta) | ⚪ Não implementado | Conta business verificada |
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
Botões abrem `https://wa.me/55<telefone>?text=<mensagem>` no WhatsApp do operador, com o resumo do pedido, o aviso de saída para entrega ou o aviso do cliente para a loja. **Nada é enviado automaticamente.** Envio automático exige a API oficial da Meta (não implementada).

## Pix
- Arquitetura: interface `PixProvider` (`apps/api/src/modules/payments/pix.provider.ts`) com `createCharge`, `verifySignature` e `refund`.
- Implementado: `SandboxPixProvider`, que gera payload marcado "SANDBOX-PIX|NAO-PAGAR" e assina webhooks com HMAC-SHA256 (`PIX_WEBHOOK_SECRET`).
- Webhook: `POST /api/webhooks/pix/:provider` com header `x-signature`. Garantias: assinatura verificada antes de qualquer efeito, evento idempotente, valor conferido, transição `PENDING→CONFIRMED` condicional, liquidação lançada uma vez só.
- A simulação de pagamento (`/payments/pix/charges/:id/simulate-payment`) é bloqueada em produção.
- Pix manual (operador informa) pode ser desativado por empresa (`pixManualAllowed=false`).
- **Para produção:** contratar um PSP (Asaas, Efí, Mercado Pago, Inter, Sicredi…), implementar `PixProvider` com a API dele, registrar a URL do webhook e configurar o segredo ou certificado (mTLS, conforme o PSP).

## Fiscal (NF-e / NFC-e)
- Interface `FiscalProvider` em `apps/api/src/modules/fiscal/fiscal.controller.ts`.
- Implementado: `TestFiscalProvider`, que **simula** autorização/rejeição (rejeita item sem NCM) e marca o documento com `isTest=true`, sem valor fiscal. **Nunca** altera o `fiscalStatus` da venda e é bloqueado com ambiente `PRODUCAO` ou `NODE_ENV=production`.
- Falha de comunicação com o provedor mantém o documento pendente, com o evento registrado.
- **Para produção:**
  1. Contratar um provedor (Focus NFe, PlugNotas, NFE.io, eNotas…).
  2. Certificado digital A1 da empresa e credenciamento na SEFAZ da UF.
  3. Parametrização tributária com o contador: CFOP, CST/CSOSN, alíquotas, CEST, regras por UF. O sistema **não** calcula tributos por conta própria.
  4. Implementar `FiscalProvider` do provedor, armazenar o XML (S3) e gerar o DANFE.
  5. Homologar cada cenário (venda consumidor, venda PJ, devolução, cancelamento, inutilização, contingência) antes de usar em produção.
- Importação de XML de NF-e de fornecedor: valida estrutura, destinatário e associa itens. **Não** valida assinatura nem situação na SEFAZ.

## Link público de pedidos
- `GET /api/public/store/:slug` (catálogo) e `POST /api/public/store/:slug/orders` (pedido), ativados por empresa.
- Expõe apenas produtos com estoque disponível e preços de venda (sem custo nem saldo exato).
- Proteções: rate limit (8 pedidos/min por IP), campo invisível anti-robô, pedido mínimo, preços recalculados no servidor.
- Recomendação para produção: adicionar CAPTCHA (ex.: Cloudflare Turnstile) se houver abuso.

## iFood e outros apps de delivery
- Hoje: lançamento manual na Central de pedidos com o canal e o número do pedido no app (evita duplicidade). "Pago no aplicativo" gera conta a receber do intermediário (repasse).
- iFood: possui API oficial para parceiros (receber, confirmar, despachar pedidos). Depende de cadastro no portal de desenvolvedores e homologação. O modelo (`orders.channel`, `externalRef` único por canal) já está preparado.
- Zé Delivery, Rappi, Aiqfome: verificar com cada plataforma a existência de API ou integrador antes de prometer a integração.
