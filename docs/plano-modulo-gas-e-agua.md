# Plano — Módulo "Gás e Água" (disk gás e distribuidora de água)

Data: 27/11/2026. Situação: **fase 1 publicada em 28/11/2026 (commit fe16b11)**; fase 2 publicada em 28/11/2026 (commit 305f43d); fase 3 publicada em 28/11/2026 (commit 6a33660, falta validar em homologação com contador); fase 4 publicada em 28/11/2026 (commit 927cf23), sem a validade do galão.

## Para quem
- **Revenda de gás (GLP):** botijão P13 (cozinha), P20 (empilhadeira), P45 (comércio). Venda no balcão e, principalmente, **entrega por telefone/WhatsApp**.
- **Distribuidora de água mineral:** galão de 20 L (e 10 L), entrega recorrente em casas e empresas.
- Muitos fazem os dois. Hoje, a maioria usa caderno, planilha ou só o WhatsApp.

## O que o DistribuiFlow já tem e serve direto
| Já existe | Uso no gás e água |
|---|---|
| Vasilhames retornáveis (cascos): troca, saldo do cliente, devolução, cobrança do casco | **Botijão e galão vazios** |
| Central de pedidos (telefone, WhatsApp, balcão, link, iFood) | Pedido do disk gás |
| Entregas e rotas, taxa por região | Entregador |
| PDV que vende sem internet, fiado com limite, financeiro | Igual |
| Nota de compra da SEFAZ | Compra do distribuidor (Ultragaz, Liquigás etc. são só dados) |
| Comodato | Botijão/bebedouro emprestado a empresas |
| NFC-e/NF-e com parametrização fiscal | Base para o gás (falta o grupo de combustível) |

## O que precisa ser criado
1. **Pacote de nicho no cadastro** — opção "Gás e água": já vem com produtos de exemplo (P13, P45, P20, galão 20 L,
   vasilhames), vasilhames configurados, entrega ligada e os nomes certos ("botijão", "galão", "troca").
2. **Troca ou completo** — botão rápido no caixa e no pedido: *Troca* (cliente entrega o vazio) ou *Completo*
   (leva o vasilhame junto, preço maior). Usa o controle de cascos que já existe.
3. **Estoque cheio × vazio, por marca** — quantos P13 cheios e vazios de cada marca; devolução de vazios ao distribuidor.
4. **Pedido rápido por telefone** — busca o cliente pelo telefone, mostra o endereço e o último pedido,
   **"repetir pedido" em 1 clique**, escolhe o entregador.
5. **Recompra prevista ("está na hora do gás")** — o sistema aprende de quanto em quanto tempo cada cliente compra
   (ex.: P13 a cada 45 dias) e mostra **"clientes para chamar hoje"**; lembrete pelo WhatsApp (link pronto agora;
   automático quando o WhatsApp oficial estiver ligado).
6. **Nota fiscal do gás** — grupo de combustível na NFC-e/NF-e: código ANP do GLP (210203001), percentual de GLP e
   valor de partida (obrigatório para GLP; sem ele a SEFAZ rejeita). ICMS monofásico (Conv. ICMS 199/2022), em geral
   CST 61 e CFOP 5.656 no varejo — **a parametrização é do contador de cada cliente**; o sistema só não deixa emitir
   nota de GLP sem esses dados. Água: NCM 2201.10.00, tributação também pela parametrização.
7. **Validade do galão** — galão de 20 L tem prazo de uso; aviso de galões vencendo (regra a confirmar antes de implementar).
8. **Acerto do entregador** — quanto cada entregador recebeu em dinheiro/PIX e quantos vazios trouxe (conferir o que
   "Entregas" já faz antes de criar).
9. **Relatórios** — botijões/galões por dia, margem por botijão, clientes que pararam de comprar.
10. **Páginas no site** — "Sistema para disk gás" e "Sistema para distribuidora de água" (como as de adega e depósito).

## Fases
| Fase | Entrega | Esforço |
|---|---|---|
| 1 | Pacote de nicho + troca/completo + estoque cheio/vazio por marca + pedido rápido por telefone + páginas no site | 3–4 dias |
| 2 | Recompra prevista + lista "chamar hoje" + lembrete pelo WhatsApp | 2–3 dias |
| 3 | Nota fiscal do GLP (testar no ambiente de homologação do emissor e validar com o contador de um cliente real) | 2–3 dias |
| 4 | Validade do galão, acerto do entregador, relatórios | 2 dias |

Cada fase com testes automáticos, publicação pela rotina normal e registro no log.

## Venda
- Mesmos planos (Essencial/Pro/Business); o módulo entra sem custo extra no começo.
- Lista de disk gás e distribuidoras de água de Brasília (Google Maps) → mensagens no WhatsApp com aprovação, poucas por dia.
- Meta: 2–3 clientes "fundadores" para ajustar antes de divulgar mais.

## Riscos
- **Nota fiscal do gás** é o ponto mais sensível: só liberar depois de testar em homologação e com contador.
- A autorização da ANP para revender gás é do cliente (o sistema pode guardar o número, não substitui).
- Já existem sistemas específicos de gás; o diferencial é o pacote completo (caixa sem internet, WhatsApp, iFood, financeiro, fiado).

## Decisões do usuário
1. Começar por gás e água juntos (recomendado) ou só um.
2. Ter um cliente-piloto (algum disk gás conhecido?) para testar a fase 1.
