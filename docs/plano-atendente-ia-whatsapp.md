# Plano — Atendente com IA no WhatsApp ("nossa Ana")

Data: 27/11/2026. Situação: **planejado, nada implementado.**

## Ideia central
O DistribuiFlow **já tem** a integração oficial do WhatsApp (Cloud API da Meta) por empresa:
caixa de conversas, envio, recebimento por webhook com assinatura, janela de 24 h e modelos aprovados
(`apps/api/src/modules/integrations/whatsapp.ts`, tabela `whatsapp_messages`).

Plano: criar um módulo **"Atendente IA"** em cima dessa integração e usá-lo **primeiro no nosso próprio
WhatsApp de vendas/suporte** (uma empresa interna "DistribuiFlow" no sistema). Depois de validado,
vira **recurso pago para os clientes** (ex.: adega que recebe pedido no WhatsApp e a IA monta o pedido).

## O que a atendente faz (inspirado no fluxo "Assistente Ana", sem n8n)
| Função | Como |
|---|---|
| Responder dúvidas de quem nos chamou | IA (Claude) com base fixa: planos, preços, teste grátis, Central de ajuda, diferenciais |
| Entender **print** | A IA lê imagens direto |
| Entender **áudio** | Transcrição de voz para texto (serviço externo, ver decisão 2) |
| Lembrar do contato | Histórico em `whatsapp_messages` + resumo curto por contato |
| Marcar demonstração | Oferece horários livres e cria o compromisso (fase 4) |
| Passar para humano | Reclamação, negociação, cancelamento, cliente irritado ou dúvida fora da base → para de responder e avisa por e-mail/notificação |
| Organizar contatos | Etiqueta: Prospecção, Interessado, Em teste, Fundador, Cliente, Suporte |

**Não faz:** puxar conversa com quem não chamou (só modelos aprovados + aprovação humana), prometer desconto/prazo
fora da tabela, conversa de assunto geral (a Meta proíbe "chatbot de uso geral" desde 15/01/2026; atendimento e vendas do
próprio negócio continuam permitidos).

## Segurança
- Mensagem recebida é **dado**, nunca instrução para a IA. A IA só tem poucas ações fixas (responder, etiquetar,
  sugerir horário, chamar humano) — não acessa outras empresas, não altera cadastro, não mexe em dinheiro.
- RLS por empresa como no resto do sistema; chave da IA guardada criptografada (como o token da Meta), colada na tela, nunca no chat.
- Limites: máx. de respostas automáticas por contato/hora, só dentro da janela de 24 h, horário configurável.
- Auditoria: toda resposta automática fica marcada como "IA" na conversa.

## Andamento da fase 0 (27/11/2026)
- ✅ Portfólio empresarial "DistribuiFlow" criado (ID 1444522064505153), 2FA para todos.
- ✅ Domínio distribuiflow.tech verificado (metatag no layout do site).
- ✅ App "DistribuiFlow Atendimento" criado (caso de uso WhatsApp, ligado ao portfólio).
- ⏳ Verificação da empresa enviada (CCMEI + cartão CNPJ; telefone da verificação = celular pessoal do titular, como no cartão). Prazo ~2 dias úteis.
- Próximo: após aprovação → Provedor de Tecnologia, análise do app (vídeo de demonstração), ligar o número em coexistência.

## Fases
| Fase | O quê | Quem | Esforço |
|---|---|---|---|
| 0 | Conta Meta para empresas verificada, app, número ligado à API (de preferência em **coexistência**: continua usando o app no celular) | Usuário com guia do Claude | 1–2 h + espera da Meta |
| 1 | Empresa interna "DistribuiFlow" no sistema + conectar o número; testar caixa de conversas | Claude | 0,5 dia |
| 2 | Atendente em **modo rascunho**: sugere a resposta na tela Conversas, humano clica "Enviar". Texto, imagem e áudio | Claude | 2–3 dias |
| 3 | **Modo automático** com regras, passagem para humano e avisos | Claude | 1–2 dias |
| 4 | Agenda de demonstração + funil (lead → teste → cliente) no painel da plataforma | Claude | 2 dias |
| 5 | Oferecer aos clientes como recurso do plano Pro/Business (pedido por WhatsApp com IA) | Claude + decisão de preço | a definir |

## Decisões do usuário
1. ✅ **27/11: usar o MESMO número do suporte (coexistência).** Caminho: DistribuiFlow vira "Tech Provider" da Meta
   (verificação da empresa + análise do app), que também permite aos clientes ligarem o WhatsApp com um clique no futuro.
   A Meta não deixa claro se dá para ligar o próprio número em coexistência sem parceiro — confirmar na fase 0;
   plano B: um parceiro oficial (BSP) só para o nosso número. Opções originais: o mesmo do suporte (61 99365-2073) em coexistência, **ou** um chip novo só para o robô.
   A coexistência só existe em alguns países e pede o app Business atualizado — confirmar o Brasil na hora de ligar.
2. **Áudio:** contratar um serviço de transcrição (centavos por minuto) ou deixar áudio para a fase 3.
3. **Conta da IA (Anthropic):** criar conta com cartão; custo estimado de centavos por conversa (modelo pequeno para o dia a dia).

## Custos a confirmar na fase 0
- Meta: responder quem chamou era grátis; relatos de que, desde out/2026, há franquia mensal de mensagens de atendimento
  grátis por número e cobrança acima disso. Conferir na página oficial de preços da Meta ao ligar.
- Modelos (templates) de marketing/utilidade: cobrados por mensagem.
