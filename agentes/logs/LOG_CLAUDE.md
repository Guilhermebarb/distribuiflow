# LOG_CLAUDE — Trilha de auditoria das sessões do Claude

Modelo de entrada em [`CLAUDE.md`](../../CLAUDE.md#log-de-auditoria). Mais nova no topo. Nunca registrar segredos.

## 2026-11-28 (Brasília) — Módulo Gás e Água, fase 4
- **Pedido:** "Sim, fase 4".
- **Pré-checagem:** produção em 0704049.
- **Execução:** commit 927cf23 — migração 20261128030000_stop_containers (delivery_stops.containerReturns); entregador informa vazios por parada; acerto usa os vazios; GET /repurchase/report e aba Vasilhames › Relatório (cheios, completos, vazios por dia; margem por unidade; clientes que pararam).
- **Pós-checagem:** 49 suítes / 272 testes locais ok; CI verde; migração aplicada; app, site e renova 200.
- **Pendências/riscos:** validade do galão não implementada (regra não confirmada; controle por unidade pouco prático); telas não conferidas logado.

## 2026-11-28 (Brasília) — Módulo Gás e Água, fase 3 (nota do GLP)
- **Pedido:** "Fase 3".
- **Pré-checagem:** campos de combustível conferidos na documentação da Focus NFe (combustivel_codigo_anp, _descricao_anp, _percentual_glp, _percentual_gas_natural_nacional/_importado, _valor_partida, _sigla_uf); a doc não confirma explicitamente o grupo na NFC-e.
- **Execução:** commit 6a33660 — products.fiscalData (CFOP/CST do item + grupo ANP, sem migração: coluna já existia); payload com grupo de combustível e unidade tributável em kg; bloqueios com motivo; seção fiscal na tela de produto; pacote de exemplo com ANP.
- **Pós-checagem:** 48 suítes / 270 testes locais ok; CI verde; app, site e renova 200.
- **Pendências/riscos:** NÃO testado na SEFAZ: validar uma NFC-e de P13 em homologação da Focus com um contador (valor de partida, CST/CSOSN do monofásico, eventuais campos de ICMS monofásico retido) antes de usar em produção.

## 2026-11-28 (Brasília) — Módulo Gás e Água, fase 2 ("Chamar hoje")
- **Pedido:** "Sim, fase 2".
- **Pré-checagem:** produção em 358e61c.
- **Execução:** commit 305f43d — migração 20261128020000_repurchase (repurchase_contacts com RLS); GET /repurchase e POST /repurchase/contacts; tela /chamar-hoje (WhatsApp com mensagem pronta, ligar, pedido); /pedidos?novo=1&telefone= abre pedido já buscando o cliente.
- **Pós-checagem:** 48 suítes / 268 testes locais ok; CI e Imagens verdes; migração aplicada, RLS ligado/forçado; app, site e renova 200.
- **Pendências/riscos:** tela não conferida visualmente logado; lembrete automático pelo WhatsApp oficial depende da fase do atendente (Meta).

## 2026-11-28 (Brasília) — Módulo Gás e Água, fase 1
- **Pedido:** "Sim, fase 1" do plano docs/plano-modulo-gas-e-agua.md.
- **Pré-checagem:** produção em 4063052; pedido por telefone com "repetir último pedido" já existia (não refeito).
- **Execução:** commit fe16b11 — migração 20261128010000_gas_agua (products.containerSaleTypeId; tabela container_stock_movements com RLS); venda "completo"; estoque de vazios (venda, cancelamento, devolução de cliente/distribuidor, compra, contagem); aba "Cheios e vazios"; segmento "Gás e água" com pacote de exemplo; bloqueio de nota de GLP (NCM 2711); páginas /sistema-para-disk-gas e /sistema-para-distribuidora-de-agua.
- **Pós-checagem:** 47 suítes / 266 testes locais ok; CI e Imagens verdes; migração aplicada e RLS ligado/forçado na tabela nova; app, site, páginas novas e renova 200.
- **Pendências/riscos:** vazios na entrega pelo entregador seguem como troca total (acerto detalhado na fase 4); nota de GLP na fase 3.

## 2026-11-27 (Brasília) — Indique e ganhe, satisfação, sugestão de compra, vídeos, segurança
- **Pedido:** "Pode fazer todas, na ordem" (7 melhorias; 2 e 5 unidas num fluxo de satisfação).
- **Pré-checagem:** produção em aefeeb2; backup automático pelo deploy.
- **Execução:** commit 5d6b522 — migrações 20261127020000_referrals e 20261127030000_nps (RLS na nps_responses); /referrals, /nps, /platform/nps, /purchase-suggestions; mês grátis aplicado na rotina diária (Asaas: apaga a próxima cobrança em aberto; anual fica manual); senhas comuns/vazadas recusadas; saída por inatividade por aparelho; vídeos na ajuda; roteiro de prospecção por WhatsApp.
- **Pós-checagem:** 46 suítes / 260 testes locais ok; CI e Imagens verdes; migrações aplicadas; app, site e renova 200.
- **Pendências/riscos:** trocar GOOGLE_REVIEW_URL pelo link curto de avaliação do Perfil da Empresa; mês grátis em plano anual é manual.

## 2026-11-27 05:00 (fuso de Brasília) — Página de status, vídeo, páginas por segmento e medição do site
- **Pedido:** página de status igual à da Condomob e confiável; depois "buscar melhorias" e fazer todas na ordem.
- **Execução:** Atlassian Statuspage (distribuiflow.statuspage.io, plano grátis, fora do nosso servidor) com 9 componentes e 13 modelos de incidente em português (feitos pelo navegador, com autorização do usuário); UptimeRobot (2 monitores, 5 min) como medição automática. Commits 2b7d8d9…fea2e1f: link "Status do sistema" (selo no rodapé e Ajuda), vídeo de 30 s, páginas /sistema-para-adega, /sistema-para-deposito-de-bebidas e /sistema-para-distribuidora-de-bebidas (FAQPage), medição de visitas/origens/cadastros (site_metrics agregado; sem cookies, IP ou dados pessoais) com painel em Plataforma › Saúde.
- **Pós-checagem:** CI e Imagens verdes; páginas, vídeo e sitemap 200; evento do site 204 (registro de teste apagado); app, site e renova 200.
- **Pendências/riscos:** usuário: Search Console (TXT no Cloudflare) e Perfil da Empresa no Google. Depoimentos quando houver cliente real. Automação UptimeRobot→Statuspage exige plano pago (status manual por modelos).

## 2026-11-27 03:00 (fuso de Brasília) — Acessos e velocidade, imagens no GitHub e ajuste do PostgreSQL
- **Pedido:** ver o volume de acesso do sistema e aplicar as melhorias 1 a 4.
- **Pré-checagem:** servidor ocioso (1 vCPU, 1,3/3,8 GB RAM, disco 35%); 2 empresas; nenhum erro em 7 dias. Vigia interno (5 min) e externo do GitHub já existiam; o externo roda irregularmente (horas entre execuções).
- **Execução:** commit 0dd637e — métricas por hora (request_metrics/request_route_metrics, 30 dias, sem dados pessoais) + painel em Plataforma › Saúde com consultas lentas (pg_stat_statements); workflow "Imagens" + scripts/deploy.sh (servidor só baixa por link temporário, sem token guardado; plano B --local); PostgreSQL com shared_buffers 256MB, pg_stat_statements e log > 500 ms (banco reiniciado na publicação, com backup antes). Cache de montagem reduzido (disco 37% → 28%); limpeza diária agora mantém 2 GB.
- **Incidente corrigido:** publicações de 26/11 (só o web) saíram de uma cópia local sem o PR #8 (impressora USB, comprovante de entrega), tirando essas telas do ar de 26 a 27/11. Causa: push falhou em silêncio (`2>/dev/null`) e o git archive usou o HEAD local. Correção: rebase sobre origin/main e nova publicação; o deploy.sh agora exige commit igual ao origin/main e CI verde.
- **Pós-checagem:** CI e Imagens verdes; app, site e renova 200; migração aplicada; métricas gravando (8 acessos na 1ª hora).
- **Pendências/riscos:** usuário criar o UptimeRobot (vigia externo confiável). Teste local de banco desligado (serviço precisa de administrador); validação feita pelo CI com PostgreSQL real.

## 2026-11-24 00:45 (fuso de Brasília) — 6 melhorias para conquistar e manter os primeiros clientes (PR, sem publicar)
- **Pedido:** implementar as melhorias 1 a 6 sugeridas (saúde dos clientes, mensagens do teste grátis, dados de exemplo, testes E2E, impressão direta na térmica, comprovante de entrega com foto/assinatura).
- **Pré-checagem:** main em 9e748e4; typecheck limpo; suíte da API verde no CI; migração mais recente 20261119000000_billing_cycle_founder.
- **Execução:** branch `claude/project-thread-yidxxg`. Migrações novas só com ADD COLUMN: `tenants.lifecycleSent` e `delivery_stops.proofPhotoKey/signatureKey` (tabelas já com RLS onde há tenantId). Painel da plataforma ganhou indicador de uso (só contagens). Rotina de mensagens do teste (LIFECYCLE_SCHEDULER=off desliga; não roda sem SMTP). Dados de exemplo marcados com [Exemplo]/EXEMPLO-, removíveis sem apagar histórico. Playwright (login, PDV+caixa, impressora USB simulada) + job `e2e` no CI. Modo de impressão WebUSB e correção do Permissions-Policy, que desde 14/11 bloqueava serial/USB (a impressão direta já existente não funcionava). Comprovante de entrega privado; rota pública /files restrita a fotos de produto.
- **Pós-checagem:** suíte da API completa no PostgreSQL 16 local com usuário sem superpoderes (RLS ativo); 5 testes E2E verdes contra o build de produção da web; build da web ok.
- **Pendências/riscos:** publicar em produção depende do OK do usuário (rotina do AGENTS.md); mensagens automáticas só começam quando o SMTP real for ligado; WebUSB no Windows pode não pegar impressora com driver de impressão instalado (aí usar porta COM).

## 2026-11-23 23:20 (fuso de Brasília) — Publicação das 24 atualizações de bibliotecas (Dependabot #7)
- **Pedido:** publicar em produção o commit 14a731b (merge do PR #7: 24 atualizações de bibliotecas, sem mudança de código nem migração).
- **Pré-checagem:** produção em 8e6f6d9 (conferido por sha256 de package-lock.json e docker-compose.yml; a pasta do servidor não é repositório git, a publicação é por `git archive | tar`); api/postgres healthy, web up; app/site/renova 200; disco 29%. CI do 14a731b verde (test + docker).
- **Execução:** backup.sh ok (dump + fotos + cópia externa cifrada conferida); arquivos do 14a731b extraídos em /opt/distribuiflow; `docker compose --env-file .env.docker up -d --build` (api e web recriadas); db-app-role.sh ok.
- **Pós-checagem:** API healthy, /api/health 200, sem erros no log da API; app/login 200, site 200, renova 200. Renova e Caddy não tocados.
- **Pendências/riscos:** @zxing (leitor de código de barras pela câmera) subiu de 0.1 para 0.2 e React para 19.3; vale testar a leitura pela câmera no celular. Não conferido visualmente com login.

## 2026-11-17 (fuso de Brasília) — Sistema mais vivo (5 melhorias visuais)
- **Pedido:** "Fazer as 5": painel vivo, pedidos/entregas ao vivo, login com cara de marca, confete nas conquistas, fonte nova nos títulos.
- **Pré-checagem:** commit anterior ace0f17 em produção, CI verde.
- **Execução:** commit 18ebdc4 — components/alive.tsx (CountUp, Greeting, Skeleton, LiveBadge, useNewIds, celebrate); painel com saudação, contagem, carregamento e confete no recorde do dia; gráficos animados; selo "ao vivo" e destaque de pedido novo; ondas no login; confete ao concluir os Primeiros passos; títulos em Bricolage Grotesque (já empacotada). Tudo desligado com prefers-reduced-motion; PDV sem mudança no fluxo de venda. Backup antes; rebuild só do web.
- **Pós-checagem:** tsc e build ok; login conferido no navegador (computador e celular); app/site/renova 200; CI verde. Painel/pedidos não conferidos visualmente (exigem login).
- **Pendências/riscos:** nenhuma.

## 2026-11-17 (fuso de Brasília) — E-mails com a marca, ilustrações, coleção da API e microanimações
- **Pedido:** aplicar as 4 ideias inspiradas no guiadevbrasil (Can I email, unDraw, Postman/Insomnia, animações) melhorando o que já existe.
- **Pré-checagem:** suíte da API 222/222; produção saudável.
- **Execução:** commit ace0f17 — moldura HTML em todos os e-mails (texto puro mantido, conteúdo escapado); ilustrações SVG próprias nas telas vazias + páginas 404/erro; coleção Postman v2.1 em /site/ com botão em /desenvolvedores; check animado no PDV e animações nos Primeiros passos (respeitam prefers-reduced-motion). Backup antes; rebuild api+web; db-app-role reaplicado.
- **Pós-checagem:** testes 225/225; build web ok; app/site/desenvolvedores/coleção 200, 404 personalizado ok; renova 200; CI verde.
- **Pendências/riscos:** nenhuma.

## 2026-11-14 12:30 (fuso de Brasília) — NCM sem custo (notas de fornecedor + sugestão por tipo de bebida)
- **Pedido:** Cosmos adiada (R$ 499,99+/mês; token só vale com plano pago); usuário escolheu as duas alternativas gratuitas.
- **Pré-checagem:** servidor alcança a Cosmos (token falso → 401 "Token Inválido"); mensagem de recusa passou a mostrar a resposta da Cosmos (commit b0d2c5e).
- **Execução:** commit 3a8515e. learnFromNfe ao guardar nota de fornecedor (EAN válido + NCM 8 dígitos → barcode_catalog, sem fornecedor/preço/empresa; completa NCM de itens da Open Food Facts); renovação preserva o já aprendido; suggestNcm no shared (cerveja, refrigerante, água, gelo, vinho, espumante, vodca, cachaça/rum, gim, licor) com testes; tela de produto mostra a sugestão.
- **Pós-checagem:** suíte 222/222; shared 6/6; API healthy; app, site, renova 200.
- **Pendências/riscos:** sugestão é só indicativa (confirmar com contador); energéticos, sucos e chás ficam sem sugestão por falta de NCM inequívoco.

## 2026-11-14 11:40 (fuso de Brasília) — Plano anual e oferta de cliente fundador
- **Pedido:** "Sim, manter e criar" — manter preços (149/249/399), criar plano anual (2 meses grátis), oferta de fundador (5 vagas, 50% por 3 mensalidades) e anunciar implantação assistida (R$ 397).
- **Pré-checagem:** cobrança via assinatura recorrente do Asaas (mensal); suíte 220/220; backup antes da publicação.
- **Execução:** commit b85eb7e. Subscription: billingCycle, founderGrantedAt/DiscountPct/ChargesLeft (migração 20261119000000_billing_cycle_founder). Valor da cobrança = chargeValue (anual ×10; fundador −50% enquanto restarem mensalidades pagas desde a concessão; ao zerar, Asaas volta ao cheio com updatePendingPayments). Upgrade no anual gera cobrança avulsa proporcional (externalReference df-sub:<id>, tratada no webhook e no sync; não renova o período). Endpoints: POST /billing/cycle; PATCH /platform/tenants/:id/founder; /public/plans com founder e yearlyMonths. Telas: assinatura (mensal/anual), painel (Fundador 50%), site (preço anual, faixa de vagas, implantação).
- **Pós-checagem:** API healthy; migração aplicada; /public/plans com founder.slotsLeft=5; app, site, renova 200.
- **Pendências/riscos:** cobrança da implantação assistida é feita manualmente (fatura avulsa no painel); vagas de fundador são concedidas manualmente após o acordo com o cliente.

## 2026-11-14 11:00 (fuso de Brasília) — Termos e privacidade publicados + alerta de segurança real
- **Pedido:** usuário informou documentos aprovados pelo advogado; checar Focus; propor preços.
- **Pré-checagem:** dados do prestador já preenchidos; faltavam suboperadores novos (Cloudflare, Backblaze, integrações) e cláusula de transferência internacional (servidor nos EUA).
- **Execução:** commit e1d5bde: ready=true, versão 2026-11-14 (web e API), suboperadores atualizados, cláusula de transferência internacional (arts. 33-36), segurança cita backup externo cifrado e proteção na borda. Publicado com backup.
- **Pós-checagem:** /termos e /privacidade 200 sem "minuta"; app, site, renova 200. Focus: token da plataforma configurado, nenhuma empresa conectada, nenhuma nota emitida.
- **Alerta de segurança real (09:10):** IP 93.123.109.247 fez 47 sondagens em ~80 s (.env, phpinfo.php) — todas 404, nada exposto; alerta por e-mail funcionou; bloqueio temporário não disparou (contadores zerados por reinício da API durante o ajuste do Cloudflare). Origem agora só aceita o Cloudflare.
- **Pendências/riscos:** advogado conferir os 2 acréscimos (suboperadores novos e transferência internacional); usuários existentes reaceitam a nova versão.

## 2026-11-14 10:50 (fuso de Brasília) — Origem fechada para fora do Cloudflare
- **Pedido:** "Sim, fechar" — recusar acesso direto ao servidor nos sites do DistribuiFlow.
- **Pré-checagem:** Cloudflare ativo e testado; renova acessado direto (não pode restringir no firewall).
- **Execução:** Caddyfile (cópia antes): nos blocos app.distribuiflow.tech e distribuiflow.tech, matcher @foraDoCloudflare (not remote_ip IPs oficiais do Cloudflare) → respond 403 + close; validado e recarregado. (Duas tentativas com sed falharam antes de alterar qualquer coisa; edição final em Python.)
- **Pós-checagem:** direto na origem 403; pelo Cloudflare app/API/site 200; www 301; renova 200; webhook chega ao sistema; watchdog sem problemas.
- **Pendências/riscos:** renovação do certificado da origem passa pelo Cloudflare (HTTP-01); erro 526 no Cloudflare = conferir renovação. Atualizar a lista de IPs do Cloudflare no Caddyfile se ela mudar.

## 2026-11-14 10:30 (fuso de Brasília) — Cloudflare na frente do DistribuiFlow
- **Pedido:** ativar o Cloudflare (pendência P1 da auditoria); usuário criou a conta e autorizou a troca dos servidores de nome.
- **Pré-checagem:** inventário do DNS (12 registros, inclusive e-mail da Hostinger); DNSSEC desligado; domínio registrado na Hostinger.
- **Execução:** Cloudflare Free, registros importados, e-mail como "Somente DNS", SSL Completo (estrito). Caddy: trusted_proxies (IPs oficiais do Cloudflare) só nos 2 blocos do DistribuiFlow (Caddy 2.6 não aceita a opção global). Nameservers trocados via API da Hostinger para conrad/jamie.ns.cloudflare.com.
- **Pós-checagem:** propagado no registro .tech e no 1.1.1.1; app/API/site 200 via Cloudflare (GRU), www 301, CSP preservada, webhook chega ao sistema, e-mail intacto, IP real registrado. **Incidente curto:** até a emissão do certificado de borda, HTTPS falhou para quem já resolvia pelo Cloudflare (minutos). **Falha encontrada e corrigida no teste:** com TRUST_PROXY=3 o IP forjado escapava do limite via Cloudflare; voltou para 2 e o teste passou nos dois caminhos (Cloudflare e direto).
- **Pendências/riscos:** opcional restringir no Caddy os sites do DistribuiFlow a conexões do Cloudflare; não ligar Bot Fight Mode; manter a lista de IPs do Cloudflare atualizada no Caddyfile.

## 2026-11-14 08:40 (fuso de Brasília) — Remoção do price-radar e limpeza de disco
- **Pedido:** retirar o price-radar, limpar tudo sobre ele e liberar espaço (confirmado pelo usuário: cópia final + exclusão + limpeza de caches).
- **Pré-checagem:** levantamento: serviço systemd price-radar (usuário radar), /opt/price-radar (503 MB, banco + 14 backups), /root/radar.db, bloco no Caddy + certificado, chave SSH "price-radar"; sem containers/cron. Disco 78% (cache de build do Docker ~30 GB).
- **Execução:** cópia final price-radar-final.tar.gz (137 MB, com .env) baixada para C:\Users\guimc e conferida por sha256; serviço parado/desativado/removido; bloco do Caddy removido com cópia do arquivo e validação antes do reload; certificado, pastas, banco, usuário e chave SSH removidos (cópias de segurança do Caddyfile e authorized_keys em /root). docker builder prune, image prune, apt-get clean. Limpeza do Docker passou de semanal para diária.
- **Pós-checagem:** nova conexão SSH por chave OK; disco 78% → 17% (40 GB livres); DistribuiFlow e renova no ar (200); radar sem resposta (esperado).
- **Pendências/riscos:** revogar nos provedores os tokens que o price-radar usava (Telegram bot, Mercado Livre app/afiliado, Instagram) — estão na cópia final. AGENTS.md atualizado (não conferir mais o radar).

## 2026-11-14 08:25 (fuso de Brasília) — Reinício do servidor (kernel)
- **Pedido:** "Vamos reiniciar" (ativar o kernel já instalado; pendência P1 da auditoria).
- **Pré-checagem:** kernel 6.8.0-142 ativo, 6.8.0-149 instalado; início automático conferido (ssh.socket, docker, caddy, ufw, fail2ban, price-radar.service; containers DistribuiFlow e renova com unless-stopped); backup local e externo feitos.
- **Execução:** systemd-run --on-active=3 systemctl reboot.
- **Pós-checagem:** de volta em 54 s; kernel 6.8.0-149; sem reinício pendente; serviços ativos; SSH só por chave e fail2ban mantidos; containers healthy; app, API, site 200; renova 200; radar 401; CSP presente.
- **Pendências/riscos:** Cloudflare/WAF (depende de troca de DNS); 12 pacotes atualizáveis (unattended-upgrades cuida dos de segurança).

## 2026-11-14 09:45 (fuso de Brasília) — Backup externo cifrado (P0)
- **Pedido:** seguir com a cópia externa e cifrada dos backups.
- **Pré-checagem:** backups só locais e sem cifragem; cópia semanal da Hostinger como única cópia fora do servidor.
- **Execução:** commit 7bf4898. age + rclone (apt). Par de chaves gerado em /dev/shm; chave privada copiada direto para o PC do usuário (C:\Users\guimc\DistribuiFlow-chave-backup, fora do repositório, sem passar pelo chat); chave pública em scripts/backup-recipient.txt. backup.sh cifra dump e fotos e envia (quando configurado) com conferência; offsite-setup.sh para o usuário configurar o destino com chaves ocultas e testar que a chave não apaga; watchdog avisa falha/atraso.
- **Pós-checagem:** sem chave não abre; com chave idêntico (sha256); restauração a partir da cópia aberta OK; chave privada apagada do servidor (shred); pasta offsite 700.
- **Pendências/riscos:** usuário criar conta (Backblaze B2 com Object Lock), rodar offsite-setup.sh e guardar a chave privada em pendrive/gerenciador de senhas.

## 2026-11-14 09:10 (fuso de Brasília) — SSH só por chave + fail2ban
- **Pedido:** aplicar o endurecimento do SSH (P0 da auditoria), autorizado pelo usuário ("Sim, aplicar").
- **Pré-checagem:** 30 dias de log: 276 logins, todos por chave (DistribuiFlow, renova, price-radar); drop-in da instalação ligava senha (50-cloud-init.conf).
- **Execução:** /etc/ssh/sshd_config.d/00-hardening.conf (sem senha, root só por chave, MaxAuthTries 3, LoginGraceTime 30, sem X11/agente); sshd -t; retorno automático em 5 min armado (systemd-run); reload. fail2ban instalado (jail sshd agressivo, ban 1h crescente até 1 semana, via ufw); journalmatch corrigido para ssh.service (Ubuntu 24.04).
- **Pós-checagem:** conexão nova por chave OK; senha recusada (Permission denied (publickey)); retorno automático cancelado só depois do teste; filtro validado no log real (3 tentativas reconhecidas); app, site 200; renova 200; radar 401.
- **Pendências/riscos:** emergência pelo terminal web da Hostinger; desbloqueio: fail2ban-client set sshd unbanip <IP>. Seguem pendentes: backup externo cifrado, reinício do kernel, Cloudflare.

## 2026-11-14 08:30 (fuso de Brasília) — Auditoria e endurecimento de segurança
- **Pedido:** auditoria de cibersegurança e implementação de proteções por prioridade, sem telas novas.
- **Pré-checagem:** auditoria completa (aplicação, rotas, banco, servidor, containers, backups, dependências, CI, histórico do git). Restauração do backup testada (OK). Teste ao vivo de falsificação de IP (não falsificável). Suíte 218/218. Backup antes da publicação.
- **Execução:** commit 866e292. Auditoria só-inclusão no banco; monitor de segurança (X-Request-Id, eventos, alertas, bloqueio temporário); containers com no-new-privileges, cap_drop, limites e rotação de logs; CSP e Permissions-Policy no web; CI com permissões mínimas, varredura de segredos, npm audit (crítico) e assinaturas; Dependabot; backups 700/600; conta de teste do banco sem login. Relatório em docs/SEGURANCA.md.
- **Pós-checagem:** API healthy; containers com as travas (docker inspect); audit_logs INSERT=t UPDATE=f DELETE=f; cabeçalhos em produção; sondagens registradas com IP real; CI verde; app, site e /desenvolvedores 200; renova 200; radar 401.
- **Pendências/riscos:** aguardando autorização: SSH sem senha + fail2ban (P0), cópia externa cifrada dos backups (P0), reinício pelo kernel (P1), Cloudflare/WAF (P1), firewall da Hostinger (P2).

## 2026-11-14 07:00 (fuso de Brasília) — Integração liberada sob pedido
- **Pedido:** o usuário perguntou se a integração não deveria depender de solicitação; seguiu a recomendação (liberação sob pedido + só proprietário).
- **Pré-checagem:** suíte 213/213; build web ok; tela conferida localmente; backup antes da publicação.
- **Execução:** commit b3328f8. Campo tenants.apiAccess (NONE/REQUESTED/ENABLED/BLOCKED); pedido pelo proprietário com e-mail à administração; cartão "Liberação da integração" no painel da plataforma (liberar/recusar/bloquear, só metadados); chaves e avisos só funcionam liberados; criação só pelo proprietário; e-mail ao proprietário na liberação. Migração 20261118000000_api_access.
- **Pós-checagem:** API healthy; migração aplicada; todas as empresas começam em NONE (nenhuma chave existia); app, site e /desenvolvedores 200; renova 200; radar 401.
- **Pendências/riscos:** nenhuma nova.

## 2026-11-14 06:20 (fuso de Brasília) — Tela de integração simplificada + página para desenvolvedores
- **Pedido:** deixar a tela de API adequada para o cliente (dono de depósito, não programador).
- **Pré-checagem:** build web ok; telas conferidas localmente; backup antes da publicação.
- **Execução:** commit 8af9f65. Aba renomeada para "Conectar sistemas", com passo a passo, termos simples, erros em frases simples e aviso de plano. Guia técnico movido para a página pública distribuiflow.tech/desenvolvedores (incluída no sitemap). Só o web foi reconstruído.
- **Pós-checagem:** /desenvolvedores 200 no domínio do site; app e site 200; renova 200; radar 401; sitemap atualizado.
- **Pendências/riscos:** nenhuma nova.

## 2026-11-14 05:30 (fuso de Brasília) — API aberta (chaves de API e webhooks)
- **Pedido:** seguir com a API aberta + webhooks.
- **Pré-checagem:** suíte 212/212 no Postgres real; build web ok; teste local (chave criada, consulta pela chave, webhook cadastrado, tela conferida; dados de teste apagados); backup antes da publicação.
- **Execução:** commit 6162436. Chaves `dfk_` (só hash gravado; permissões = lista segura ∩ escolhidas ∩ as de quem criou; bloqueadas em rotas sem permissão explícita, de conta e da plataforma; exige plano com integrações). Webhooks em /outbound-webhooks (o caminho /webhooks já é de recebimento): fila gravada na mesma transação via auditoria, HMAC-SHA256 `t=,v1=`, 8 tentativas (~2 dias), desliga após 50 falhas, checagem de IP interno na conexão. Tela Configurações › API e webhooks com guia. Migração 20261117000000_open_api (3 tabelas com RLS forçado).
- **Pós-checagem:** API healthy; migração aplicada; RLS t/t nas 3 tabelas; chave inválida recusada (401 API_KEY_INVALID) em produção; app e site 200; renova 200; radar 401.
- **Pendências/riscos:** primeira integração real (ex.: loja virtual) para validar o fluxo de pedidos; documentação pública fora do sistema (hoje o guia fica dentro de Configurações).

## 2026-11-14 04:10 (fuso de Brasília) — Cadastro pelo código de barras
- **Pedido:** seguir com o cadastro de produto pelo código de barras.
- **Pré-checagem:** suíte 206/206 no Postgres real; build web ok; teste manual local (EAN real preenchido pela Open Food Facts); backup antes da publicação.
- **Execução:** commit 998719c. Consulta por EAN (memória da plataforma → Cosmos com token da plataforma → Open Food Facts); preenchimento de descrição, marca, NCM, CEST, foto e embalagens; aviso de código já cadastrado; cartão da Cosmos no painel da plataforma (token cifrado). Migração 20261116000000_barcode_catalog (tabela da plataforma, sem empresa: dado público de produto).
- **Pós-checagem:** API healthy; migração aplicada; permissão do usuário da aplicação na tabela nova ok; app e site 200; renova 200; radar 401.
- **Pendências/riscos:** decidir se assina a Cosmos (sem token, só a base gratuita, sem NCM e com menos produtos brasileiros); conferir nos termos da Cosmos o uso da memória compartilhada entre clientes; documentação oficial da Cosmos bloqueia leitura automática, formato confirmado por biblioteca de terceiros e validado ao salvar o token.

## 2026-11-14 02:50 (fuso de Brasília) — Notas de compra automáticas (SEFAZ via Focus MDe)
- **Pedido:** seguir com as notas de compra automáticas.
- **Pré-checagem:** suíte da API 201/201; build web ok; backup feito antes da publicação.
- **Execução:** commit 238ed3b. Busca de hora em hora das NF-e emitidas contra o CNPJ, ciência automática, importação do XML completo, entrada em um clique (fornecedor, pedido, estoque, custo, parcelas, confirmação na SEFAZ), vínculo aprendido. Tela Compras › Notas de fornecedores. Migração 20261115000000_received_invoices (tabelas received_invoices e supplier_product_links com RLS forçado).
- **Pós-checagem:** API healthy; migração aplicada; RLS t/t nas duas tabelas; app e site 200; renova 200; radar 401.
- **Pendências/riscos:** empresas já cadastradas na Focus precisam salvar de novo os dados fiscais para ligar a manifestação; testar com nota real; rever o post #34 do LinkedIn (07/12) — agora a afirmação é verdadeira.

## 2026-11-13 (Brasília) — Site de apresentação em distribuiflow.tech
- **Pedido:** página profissional do sistema. Decisões do usuário: mostrar preços, botão principal "Teste grátis", contato só por e-mail.
- **Pré-checagem:**
  - suíte completa com 198 testes verdes (1 novo: `GET /api/public/plans`, só com dados de vitrine);
  - página conferida localmente no computador e no celular, sem rolagem lateral; o botão do topo que quebrava linha foi corrigido;
  - separação por endereço testada com cabeçalho Host.
- **Execução:**
  - commit 58cf495:
    - `/` mostra o site fora do `app.` (planos lidos da API a cada 10 min, JSON-LD, Open Graph, canonical);
    - o middleware leva as telas do sistema acessadas pelo domínio do site para `app.`, e o www para o domínio sem www;
    - robots indexa só o site; sitemap.
  - commit 695c9c9: `API_INTERNAL_URL` também em execução no container web. Sem isso, os planos não apareciam em produção (a variável só existia durante a montagem).
  - **Caddy (servidor compartilhado):** copiado `/etc/caddy/Caddyfile.bak-*`, alterado **só** o bloco `distribuiflow.tech` (era um redirecionamento para `app.`, agora entrega o site, e o www redireciona para o domínio sem www); `caddy validate` ok e `systemctl reload caddy`.
- **Pós-checagem:**
  - backup do banco antes da publicação do código;
  - `distribuiflow.tech` 200 com os planos e o botão "Começar teste grátis";
  - www 301; `/login` 308 para `app.`; `app.` segue funcionando;
  - renova 200, radar 401;
  - CI verde em 695c9c9. O 58cf495 foi cancelado porque o commit seguinte chegou em cima; o código dele está contido no 695c9c9.
- **Pendências/riscos:**
  - o cadastro sempre começa no Essencial (a página informa isso);
  - "sem taxa de implantação" foi retirado (é decisão comercial do usuário);
  - a caixa de e-mail suporte@distribuiflow.tech precisa existir e ser lida.

## 2026-11-13 (Brasília) — Publicação G11 (PDV sem internet) e kit da marca
- **Pedido:**
  - etapa G11;
  - o usuário pediu a logomarca: kit gerado em `apps/web/public/marca` (commit aa31a9f).
- **Pré-checagem:**
  - suíte completa local com 197 testes verdes (3 novos);
  - build da web ok.
  - Teste manual local com a API derrubada: busca e preço pelo catálogo local, venda em dinheiro guardada com comprovante de contingência e religar a API. A venda foi registrada sozinha (nº 9) com a hora real e a fila ficou vazia.
- **Execução:** commit 6aa500a.
  - `GET /products/offline-catalog`, sem custo nem margem, guardado em IndexedDB e renovado a cada 10 min.
  - Preço local com a mesma regra do servidor; venda sem cliente, crediário, cashback ou comanda.
  - Fila idempotente, enviada em ordem.
  - Checkout `offline`:
    - honra os preços mostrados e marca as divergências em `offlineFlags`;
    - `completedAt` é a hora real da venda;
    - `forceNegative` libera a saída de estoque (com auditoria);
    - aceita até 15 dias.
  - O service worker v2 guarda a tela `/pdv` e `/_next/static`, sem dados da API; um resumo local de usuário, caixa e atalhos permite abrir o PDV sem internet.
  - O caixa não fecha com vendas pendentes no computador; as vendas aparecem marcadas na lista.
- **Pós-checagem:**
  - backup feito;
  - migração `20261114900000_offline_pdv` aplicada;
  - API conectada como `distribuiflow_app`;
  - `/pdv` 200, `sw.js` v2, catálogo 401 sem login, logo pública 200;
  - renova 200, radar 401;
  - CI verde.
- **Pendências/riscos:**
  - **NFC-e em contingência (emissão offline) não implementada**: a nota sai depois do registro, o que precisa ser validado com o contador;
  - a reabertura do PDV com o computador reiniciado sem internet não foi testada em produção (depende do navegador ter guardado a tela antes);
  - a fila fica só no computador onde a venda foi feita.

## 2026-11-13 (Brasília) — Publicação G10 (comandas e mesas)
- **Pedido:** etapa G10. O usuário aprovou a ordem seguinte: G11, notas de compra automáticas, cadastro pelo código de barras e API aberta.
- **Pré-checagem:**
  - suíte completa local com 194 testes verdes (3 novos);
  - build da web ok;
  - teste manual local completo: abrir mesa, lançar com observação, fechar no PDV com taxa, pagar e conferir o comprovante.
  - O teste manual achou dois defeitos, corrigidos antes de publicar:
    - Desconto, Pagamentos e o atalho F8 ficavam travados no fechamento de comanda;
    - o cursor não ia para o campo de produto.
- **Execução:** commit 311d5a2.
  - Tabelas `tabs` e `tab_items`; nome único entre as comandas abertas (índice único parcial).
  - Preço fixado no lançamento; cancelamento de item com motivo e permissão `tabs.cancel_item`; transferir e juntar.
  - Conta de conferência para a térmica.
  - Checkout com `tabId`: os itens vêm da comanda, a comanda é travada e fecha na mesma transação, e o estoque só baixa ali.
  - `Sale.serviceFee`: na NFC-e e na NF-e sai como `valor_outras_despesas`; não entra na base do cashback.
  - Perfil Garçom criado nas empresas existentes; formas de pagamento em português no comprovante.
- **Pós-checagem:**
  - backup feito;
  - migração `20261114800000_tabs` aplicada, com RLS forçado em `tabs` e `tab_items`;
  - perfil Garçom presente nas 2 empresas;
  - API conectada como `distribuiflow_app`;
  - `/comandas` e `/pdv` 200; renova 200; radar 401;
  - CI verde.
- **Pendências/riscos:**
  - **validar com o contador** a taxa de serviço como "outras despesas" na nota;
  - comandas não aparecem no menu de empresas sem o módulo "balcão" (comportamento esperado).

## 2026-11-13 (Brasília) — Mercado Pago: botão "Conectar" ativado em produção e ajustes
- **Pedido:** o usuário perguntou se o cliente precisaria criar uma aplicação no Mercado Pago Developers.
- **Pré-checagem:**
  - o usuário cadastrou a URL de redirecionamento e ativou as credenciais de produção da aplicação "DistribuiFlow PDV";
  - colou o Client ID e o Client Secret no Painel da plataforma, pela interface e não pelo chat;
  - conferido no banco, sem expor valores: `mercadopago_platform` salvo com o segredo criptografado;
  - teste de conexão pelo botão: OK. A conta não tem maquininha Point vinculada, por isso a lista veio vazia.
- **Execução:** commit eefa13e.
  - Nova rota `POST /integrations/mercadopago/terminals/refresh` e botão "Atualizar lista".
  - Corrigido o aviso que mandava clicar em "Trocar token", um botão que não existe na conexão pelo botão.
  - O quadro de webhook manual fica escondido para quem conectou pelo botão: o cliente não tem aplicação própria, e o PDV confirma consultando a cada 2 s.
- **Pós-checagem:**
  - 15 testes de integrações verdes, incluindo o novo;
  - backup feito;
  - `/configuracoes` 200; a rota nova responde 401 sem login;
  - renova 200, radar 401;
  - CI verde.
- **Pendências/riscos:**
  - venda real com maquininha Point ainda não testada;
  - webhook da plataforma para contas conectadas pelo botão fica como melhoria futura (hoje a confirmação é por consulta).

## 2026-11-13 (Brasília) — Publicação G9 (inventário pelo celular)
- **Pedido:** etapa G9 da lista de melhorias.
- **Pré-checagem:**
  - suíte completa local com 191 testes verdes (3 novos);
  - build da web ok;
  - teste manual completo no ambiente local, em tamanho de celular: abrir, buscar, contar por caixa, leitura por código + Enter, desfazer, zerar os não contados e enviar para aprovação.
- **Execução:** commit 03da397.
  - Tela `/inventario` em cima do inventário existente.
  - Lançamentos `inventory_count_entries`: somados entre várias pessoas, idempotentes por `clientRef` (fila offline) e desfeitos uma vez só (índice único parcial).
  - Contagem às cegas: a lista do celular não traz o saldo do sistema.
  - Produto fora da lista entra só com confirmação.
  - **Mudança de regra na aprovação:** o ajuste passa a ser contado − saldo no momento da contagem (`balanceAtCount`), preservando vendas e entradas posteriores. Contagens antigas, sem esse dado, mantêm o comportamento anterior.
- **Pós-checagem:**
  - backup feito;
  - migração `20261114700000_inventory_mobile` aplicada, com RLS forçado em `inventory_count_entries`;
  - API conectada como `distribuiflow_app`;
  - `/inventario` 200 e a API de contagem 401 sem login;
  - renova 200, radar 401;
  - CI verde.
- **Pendências/riscos:**
  - a fila offline não foi testada com o sinal caindo de verdade (segue o mesmo padrão do app do vendedor);
  - a leitura pela câmera de um celular real não foi testada.

## 2026-11-13 (Brasília) — Publicação G8 (etiquetas) e correção do foco das janelas
- **Pedido:**
  - o usuário relatou que, ao digitar no segundo campo de uma janela, o cursor voltava para o primeiro;
  - etapa G8 da lista de melhorias.
- **Pré-checagem:** suíte completa local com 188 testes verdes (2 novos); typecheck e build da web ok.
- **Execução:**
  - correção, commit 5de4f8c: o `Modal` refazia o foco inicial a cada render, porque `onClose` muda a cada render; agora o foco é dado só ao abrir. Vale para todas as janelas.
  - G8, commit c93747d: sem migração.
    - Dados vêm de `/labels/data` (mesma regra de preço do PDV, promoção de/por, preço por embalagem, atacado).
    - Origem dos produtos: "preço ou promoção mudou desde" (histórico de preços e promoções) ou itens de um recebimento de compra.
    - EAN-13 e Code 128 gerados em SVG no navegador.
    - Folhas A4 e Pimaco (Carta) e rolos térmicos de 40×25 a 100×50 mm.
    - O tamanho do preço se ajusta à largura da etiqueta.
- **Pós-checagem:**
  - amostras das etiquetas conferidas visualmente no navegador;
  - EAN-13 conferido contra vetor de referência; tabela do Code 128 validada;
  - backup feito antes de cada publicação;
  - `/etiquetas` 200 e `/api/labels/receipts` 401 sem login;
  - renova 200, radar 401;
  - CI verde nos dois commits.
- **Pendências/riscos:**
  - ainda não houve impressão física em impressora térmica nem em folha Pimaco; as margens das folhas são as nominais e podem pedir ajuste fino;
  - leitura dos códigos por leitor real não testada.

## 2026-11-13 (Brasília) — Publicação G7 (vasilhames e comodato)
- **Pedido:** etapa G7 da lista de melhorias.
- **Pré-checagem:** suíte completa local com 186 testes verdes (4 novos); typecheck da API e build da web ok.
- **Execução:** commit abba175.
  - Vasilhames: tipos de vasilhame com valor do casco e vínculo com produto.
  - Checkout com `containerReturns`: a troca é o padrão e a diferença exige cliente identificado.
  - Cancelamento desfaz os movimentos de casco; devolução de produto abate só a dívida da própria venda.
  - Receber e cobrar cascos; a cobrança gera conta a receber.
  - Comodato: equipamento com um empréstimo ativo por vez (índice único parcial), consumo mínimo comparado com as compras do mês, termo para imprimir e devolução.
- **Pós-checagem:**
  - backup feito;
  - migração `20261114600000_containers_assets` aplicada, com RLS forçado em `container_types`, `container_movements`, `assets` e `asset_loans`;
  - API conectada como `distribuiflow_app`;
  - `/vasilhames` e `/pdv` 200; renova 200; radar 401;
  - CI verde.
- **Pendências/riscos:**
  - pedidos entregues pela central e pelas rotas usam troca completa: ainda não há campo de vazios recebidos nessas telas;
  - o termo de comodato é um modelo simples e precisa de revisão do advogado;
  - as telas não foram testadas visualmente.

## 2026-11-13 (Brasília) — Publicação G6 (fidelidade e cashback)
- **Pedido:** etapa G6 da lista de melhorias.
- **Pré-checagem:** suíte completa local com 182 testes verdes (4 novos); typecheck da API e build da web ok.
- **Execução:** commit 98b8550.
  - Extrato `loyalty_entries`: ganho, uso, vencimento, estorno e ajuste.
  - O cashback usado entra como desconto da venda e não conta no limite de desconto do operador.
  - Trava do cliente contra uso duplo do saldo.
  - Cancelamento e devolução estornam de forma proporcional.
  - Pedidos de marketplace não geram cashback.
- **Pós-checagem:**
  - backup feito;
  - migração `20261114500000_loyalty` aplicada, com RLS forçado em `loyalty_entries`;
  - API conectada como `distribuiflow_app`;
  - `/configuracoes` 200, renova 200, radar 401;
  - CI verde.
- **Pendências/riscos:**
  - o cashback vem desligado e cada empresa ativa em Configurações › Operação;
  - as telas não foram testadas visualmente.

## 2026-11-13 (Brasília) — Publicações G4 (app instalável, impressora e gaveta) e G5 (comissão)
- **Pedido:** etapas G4 e G5 da lista de melhorias.
- **Pré-checagem:** suíte completa local verde; typecheck da API e da web.
- **Execução:**
  - G4, commit e459213: manifest, service worker e página offline; impressão ESC/POS (USB/serial) e modo navegador 58/80mm; abertura de gaveta;
  - G5, commit fc4a075: percentuais por vendedor e por categoria, cálculo sobre o vendido líquido, pagamento como conta a pagar sem repetir período;
  - **incidente G4:** a imagem da web não copiava `public/` e `sw.js`, ícones e `offline.html` respondiam 404 em produção. O Dockerfile foi corrigido no commit da G5.
- **Pós-checagem:**
  - backup antes de cada publicação;
  - migração `20261114400000_commissions` com RLS forçado nas três tabelas `commission_*`;
  - `sw.js`, ícone, `offline.html` e `/comissoes` respondendo 200;
  - renova 200, radar 401;
  - CI verde em e459213 e fc4a075.
- **Pendências/riscos:** impressão física e gaveta não foram testadas com equipamento real.

## 2026-11-13 (Brasília) — Publicações G2 (taxa por bairro e acompanhamento) e G3 (promoções e combos)
- **Pedido:** etapas G2 e G3 da lista de melhorias.
- **Pré-checagem:**
  - suíte completa local (G2: 170 testes; G3: 175 testes);
  - typecheck da API e da web.
- **Execução:**
  - G2, commit fccc4d2: tabela de bairros, taxa calculada no servidor e link público `/acompanhar/<token>` sem endereço nem telefone;
  - G3, commit 9e881da: promoções aplicadas no cálculo de preço (vale o menor preço) e combos/kits que baixam e reservam os componentes; o estoque próprio do kit fica bloqueado.
- **Pós-checagem:**
  - backup feito antes de cada publicação;
  - migrações `20261114200000_delivery_zones_tracking` e `20261114300000_promotions_kits` aplicadas;
  - `promotions` e `product_kit_items` com RLS forçado;
  - API conectada como `distribuiflow_app`; páginas novas respondendo 200;
  - renova 200, radar 401;
  - CI verde nos dois commits.
- **Pendências/riscos:** a G2 foi testada visualmente só no ambiente local; promoções e combos ainda não foram testados por um usuário real.

## 2026-11-13 14:50 (Brasília) — Publicação G1 (arquivos para o contador) concluída após interrupção
- **Pedido:** publicar a G1; o comando local foi interrompido pelo usuário durante o build remoto.
- **Pré-checagem:**
  - commit 30dc41a já estava no GitHub;
  - no servidor: backup das 14:45 feito, build em andamento e a versão anterior no ar, saudável.
- **Execução:** nenhuma ação repetida. O processo remoto terminou sozinho (build, `up -d`, `db-app-role.sh` às 14:50).
- **Pós-checagem:**
  - migração `20261114100000_accounting_export` aplicada;
  - `accounting_exports` com RLS forçado;
  - API conectada como `distribuiflow_app`;
  - `/api/health` 200; download com token inválido 404; renova 200, radar 401 (normal);
  - CI de 30dc41a verde.
- **Pendências/riscos:** nenhuma.

## 2026-11-13 (Brasília) — Inicialização da governança de agentes
- **Pedido:** padronizar o repositório para agentes de IA (índice modular, regras globais, operação do Claude, segurança do `.gitignore`, relatório de economia de tokens).
- **Pré-checagem:**
  - raiz já enxuta (sem relatórios, dumps ou caches soltos);
  - `.env`, `.env.docker` e `.env.pgtest` já ignorados;
  - nenhum certificado ou exportação versionado;
  - varredura de segredos nos arquivos versionados: só chaves **falsas** de teste (`$aact_hmlg_000…`) e a URL do banco local de desenvolvimento num comentário do `.env.example`.
- **Execução:**
  - `.gitignore` reforçado: `.env.*` com exceção dos exemplos; `*.pem`, `*.key`, `*.pfx` e `*.p12` (certificado A1), `*.crt`, `*.kdbx`, `*.enc`; dumps; exportações `*.pdf`, `*.xlsx`, `*.csv` e `*.zip`, com exceção de `docs/exemplos/` e fixtures de teste; pastas de saída ancoradas na raiz (`/reports/`, `/backups/`), porque sem âncora `reports/` escondia `apps/api/src/modules/reports/`;
  - `README.md` refeito como índice (alerta para agentes, tabela da raiz, mapa modular com leitura sob demanda, comandos);
  - criados `AGENTS.md`, `CLAUDE.md` e esta pasta de logs.
- **Pós-checagem:**
  - `git ls-files -ci --exclude-standard` vazio (nenhum arquivo versionado ficou ignorado);
  - exemplos de `.env`, `docs/exemplos/extrato-demo.ofx` e `scripts/db-app-role.sql.tpl` continuam versionados.
- **Pendências/riscos:**
  - a publicação da etapa G1 (arquivos para o contador) foi interrompida localmente durante o build remoto; o processo continuou no servidor e o resultado é conferido antes de qualquer nova publicação.
