# Segurança do DistribuiFlow — auditoria, controles e planos

**Data da auditoria:** 14/11/2026 · **Escopo:** aplicação (NestJS + Next.js), banco PostgreSQL, servidor (VPS Hostinger, Ubuntu 24.04, Docker + Caddy), cadeia de suprimentos e CI.
**Referências:** OWASP Top 10 / API Security Top 10 / ASVS, CIS Controls, NIST CSF 2.0, LGPD/ANPD.
**Importante:** este documento **não** declara conformidade ou certificação. Ele registra o que foi verificado, com evidência, e o que ficou pendente.

---

## 1. Diagnóstico inicial (o que já existia e foi verificado)

| Área | Controle encontrado | Evidência da verificação |
|---|---|---|
| Senhas | Argon2id (`@node-rs/argon2`); verificação simulada para usuário inexistente (evita descobrir e-mails pelo tempo) | `auth.service.ts` |
| Força bruta | Bloqueio da conta após 5 erros (15 min) + limite por IP (login 10/min, cadastro 5/min) | Teste ao vivo: limite respeitado na 21ª requisição em rota de 20/min |
| IP real / falsificação | `trust proxy` = 2 (Caddy → Next → API); `X-Forwarded-For` forjado **não** escapa do limite | Teste ao vivo com 25 IPs falsos: bloqueio na 21ª |
| Sessão | Token aleatório de 256 bits, guardado só como hash; sessão nova a cada login (sem fixação); expira em 12 h; cookies `HttpOnly`, `Secure`, `SameSite=Lax`; revogação nas trocas e redefinições de senha | `auth.service.ts`, `auth.controller.ts` |
| CSRF | Double-submit (cookie + cabeçalho) para sessões por cookie | `auth.guard.ts` |
| MFA | TOTP com códigos de recuperação; obrigatório para o painel da plataforma; opcional/forçável para administradores da empresa | `auth.guard.ts` |
| Autorização | Guard global: permissão por rota, plano por recurso, empresa sempre da sessão (nunca do cliente) | Varredura de todas as rotas: só 9 rotas de leitura sem permissão específica, todas inofensivas ou com checagem interna |
| Multiempresa | RLS (`FORCE`) em todas as tabelas com `tenantId`; a aplicação roda com usuário sem `BYPASSRLS` | Teste automatizado `rls.spec.ts` (consultas "sem filtro" não enxergam a outra empresa) |
| Injeção SQL | Prisma (consultas parametrizadas); 1 uso de SQL "cru" com nome de tabela fixo e parâmetros | `finance.service.ts:128` |
| XSS | React escapa a saída; 1 HTML direto (JSON-LD do site, dado da plataforma) | `app/page.tsx` |
| Mass assignment | Zod em todas as entradas (campos desconhecidos são descartados) | `common/zod.ts` |
| Uploads | Só imagens (assinatura binária conferida, não a extensão), 2 MB, nome aleatório, `nosniff` + CSP `default-src 'none'` na entrega | `files.ts` |
| SSRF | Webhooks de saída: só `https`, IP conferido **na conexão** (vale contra troca de DNS), sem redirecionamento; fotos só de hosts conhecidos | `open-api.ts`, `barcode-info.ts` |
| Webhooks recebidos | Asaas, Mercado Pago, iFood, WhatsApp e Pix: assinatura/segredo conferidos em tempo constante | `timingSafeEqual` em todos |
| Erros | Sem pilha nem detalhe interno para o cliente; código para o suporte | `exception.filter.ts` |
| Segredos guardados | Tokens de integração cifrados com AES-256-GCM | `totp.ts` (`encryptSecret`) |
| Rede | UFW com `DROP` por padrão: só 22, 80, 443; banco, API e web escutam só em `127.0.0.1` | `ss`, `ufw status` |
| Containers | API e web rodam como usuário comum (`node`) | `Dockerfile` |
| Backups | Diário 03:15 + verificação de integridade (sha256) + teste de restauração semanal; cópia semanal da VPS inteira pela Hostinger em outro servidor | **Restauração testada em 14/11**: todas as tabelas iguais à produção |
| Segredos no código | `.env` fora do git | **Varredura do histórico inteiro: nada encontrado** |

## 2. Matriz de riscos

Legenda: **C** = confirmado na auditoria · **P** = risco potencial.

| # | Ameaça / falha | Componente | Impacto | Prob. | Nível | Situação | Prioridade |
|---|---|---|---|---|---|---|---|
| 1 | SSH aceitava **senha** e login direto como root; sem fail2ban | Servidor | Tomada total do servidor (3 projetos) | Média | **Crítico (C)** | **Corrigido em 14/11** (§3) | P0 |
| 2 | Backups diários só no mesmo servidor e sem criptografia | Backup | Perda de até 7 dias em ransomware ou perda da VPS | Média | **Alto (C)** | Cifragem e envio **implementados e testados**; falta só o responsável criar o destino e rodar `offsite-setup.sh` (§6) | P0 |
| 3 | Auditoria podia ser alterada ou apagada pela aplicação | Banco | Invasor apaga os rastros | Baixa | Alto (C) | **Corrigido** | P1 |
| 4 | Sem detecção de ataques nem alertas de segurança | API | Ataque passa despercebido | Média | Alto (C) | **Corrigido** | P1 |
| 5 | Containers sem `no-new-privileges`, capacidades, limites de memória e processos | Docker | Escalada dentro do container; um serviço derruba os outros | Baixa | Médio (C) | **Corrigido** | P1 |
| 6 | Logs do Docker sem limite de tamanho | Docker | Disco cheio → sistema fora do ar | Média | Médio (C) | **Corrigido** | P1 |
| 7 | Web sem CSP, anunciando `X-Powered-By` | Next.js | XSS com mais impacto; clickjacking; varreduras | Baixa | Médio (C) | **Corrigido** | P1 |
| 8 | CI com token padrão, sem varredura de segredos nem de dependências | GitHub | Vazamento de segredo despercebido; dependência maliciosa | Baixa | Médio (C) | **Corrigido** | P1 |
| 9 | Backups legíveis por qualquer usuário do servidor (644) | Backup | Vazamento de dados de clientes | Baixa | Médio (C) | **Corrigido** (700/600) | P1 |
| 10 | Usuário e banco de **teste** dentro do PostgreSQL de produção | Banco | Conta desnecessária | Baixa | Baixo (C) | **Corrigido** (conta sem login); perfil documentado | P1 |
| 11 | Kernel com atualização pendente (reinício necessário) | Servidor | Falhas corrigidas não ativas | Baixa | Médio (C) | **Corrigido em 14/11** (6.8.0-142 → 6.8.0-149) | P1 |
| 12 | 7 vulnerabilidades em dependências (4 altas, 3 moderadas) | npm | Ver §5: nenhuma alcançável pelo uso atual | Baixa | Baixo (C) | Aceito com justificativa; atualização planejada | P2 |
| 13 | Sem WAF nem mitigação de DDoS na borda | Rede | Indisponibilidade em ataque volumétrico | Baixa | Médio (P) | **Corrigido em 14/11**: Cloudflare (plano Free) na frente de distribuiflow.tech, www e app | P1 |
| 14 | Sem firewall de rede no provedor (só UFW) | Rede | Se o UFW for desligado por engano, tudo abre | Baixa | Médio (P) | Recomendação (§6) | P2 |
| 15 | PostgreSQL sem TLS | Banco | Tráfego só dentro da rede Docker local, sem exposição | Muito baixa | Baixo (P) | Aceito (sem ganho real hoje) | P2 |
| 16 | Disco da VPS sem criptografia em repouso | Servidor | Acesso físico no provedor | Muito baixa | Baixo (P) | Aceito; segredos sensíveis já cifrados na aplicação | P2 |
| 17 | CSP com `'unsafe-inline'` em scripts (exigido pelo Next sem nonce) | Web | Reduz a proteção da CSP contra XSS | Baixa | Baixo (C) | Melhoria futura (nonce) | P2 |
| 18 | Proteção de branch indisponível (repositório privado, plano gratuito) | GitHub | Envio direto à `main` sem revisão | Baixa | Baixo (C) | Recomendação (§6) | P2 |
| 19 | Caminho de arquivo comparado sem separador (`uploads2/`) | API | Teórico: o nome do arquivo já é validado por expressão regular | Muito baixa | Baixo (C) | **Corrigido** | P2 |
| 20 | JSON-LD do site sem escape de `<` | Web | Só dado da plataforma; teórico | Muito baixa | Baixo (C) | **Corrigido** | P2 |

## 3. Controles implementados nesta etapa (commit `866e292`)

| Controle | Arquivos | Teste / verificação |
|---|---|---|
| Auditoria **só-inclusão**: o usuário da aplicação perdeu `UPDATE`, `DELETE` e `TRUNCATE` em `audit_logs` (reaplicado a cada publicação) | `scripts/db-app-role.sql.tpl` | `rls.spec.ts` (alterar, apagar e truncar são recusados) · produção: `INSERT=t UPDATE=f DELETE=f` |
| **Monitor de segurança** na API: identificador de correlação (`X-Request-Id`); classificação de sondagens, injeção SQL/NoSQL, travessia, XSS e comandos; eventos JSON com severidade; registro na auditoria (sem parâmetros nem segredos); e-mail à administração por limite (40 negações ou 10 tentativas suspeitas em 5 min por IP, no máximo 1 por IP por hora e 10 por hora no total); **bloqueio temporário de 15 min** só para varredura em massa (30 sondagens em 5 min). Nunca bloqueia para sempre. | `modules/platform/security-monitor.ts`, `bootstrap.ts`, `exception.filter.ts` | `security-monitor.spec.ts` (4 testes) · produção: sondagens registradas com o IP real |
| **Containers**: `no-new-privileges`, `cap_drop: ALL` (API e web), limites de memória (API 768 MB, web 512 MB, banco 1 GB) e de 256 processos, logs com rotação (5 × 10 MB) | `docker-compose.yml` | `docker inspect` em produção |
| **Cabeçalhos web**: CSP (scripts, estilos e conexões só da própria origem; `frame-ancestors 'none'`; `object-src 'none'`; `base-uri` e `form-action` restritos), `Permissions-Policy` (câmera, localização e conexão direta com impressora — USB e serial — só no próprio sistema), sem `X-Powered-By` | `apps/web/next.config.ts` | Navegação local (painel, PDV, produtos, etiquetas, site) sem nenhuma violação no console · produção: cabeçalhos presentes |
| **CI**: token só leitura, varredura de segredos, `npm audit` barrando falha crítica, verificação das assinaturas dos pacotes (procedência) | `.github/workflows/ci.yml`, `scripts/secret-scan.sh` | CI verde; a varredura **pegou** um segredo plantado de propósito e ignora valores fictícios de teste |
| **Dependabot**: atualizações de segurança semanais como pedido de revisão (com testes), nunca aplicadas sozinhas | `.github/dependabot.yml` | — |
| **Backups** com permissão só do administrador (`umask 077`, pasta 700) | `scripts/backup.sh` | Produção: pasta 700, arquivos 600 |
| Conta de teste do banco sem login; aviso para nunca rodar o perfil de testes em produção | Servidor, `docker-compose.yml` | `rolcanlogin = f` |
| Caminho de arquivo com separador; escape do JSON-LD | `files.ts`, `app/page.tsx` | Testes existentes |

| **SSH só por chave** (`PasswordAuthentication no`, `PermitRootLogin prohibit-password`, `MaxAuthTries 3`, `LoginGraceTime 30`, sem X11 e sem encaminhamento de agente) com retorno automático armado durante a mudança; **fail2ban** (ban de 1 h após 5 falhas em 10 min, crescente até 1 semana, via UFW) | `/etc/ssh/sshd_config.d/00-hardening.conf`, `/etc/fail2ban/jail.d/00-distribuiflow.local` | Conexão nova por chave OK; senha recusada (`Permission denied (publickey)`); filtro validado contra o log real (3 tentativas de robôs reconhecidas) |

| **Cópia externa cifrada**: cada backup diário também é cifrado com chave **pública** (age: X25519 + ChaCha20-Poly1305); o servidor não consegue abrir; a chave privada ficou só com o responsável (fora do servidor). Envio por rclone com conferência; chave de envio sem permissão de apagar + Object Lock no bucket; a vigia avisa falha ou atraso | `scripts/backup.sh`, `scripts/offsite-setup.sh`, `scripts/backup-recipient.txt`, `scripts/watchdog.sh` | Sem a chave não abre; com a chave, idêntico ao original (sha256); **restauração a partir da cópia aberta OK**; chave privada apagada do servidor (`shred`) |

| **Cloudflare na borda** (DDoS, WAF gerenciado do plano Free, TLS na borda) para `distribuiflow.tech`, `www` e `app`; e-mail (MX, SPF, DKIM, DMARC, autodiscover) mantido como "Somente DNS"; SSL **Completo (estrito)**. No Caddy, `trusted_proxies` com os IPs oficiais do Cloudflare **só nos blocos do DistribuiFlow** (o renova não muda); `TRUST_PROXY=2` (Cloudflare/Caddy → Next → API: o Next não acrescenta um salto) | `/etc/caddy/Caddyfile`, `.env.docker` | Pelo Cloudflare: 200 em app/API/site, cabeçalhos de segurança preservados, webhook chega ao sistema; **IP falso não escapa do limite nem pelo Cloudflare nem direto no servidor** (bloqueio na 21ª); IP real registrado. Durante a ativação, o HTTPS ficou indisponível por alguns minutos para quem já resolvia pelo Cloudflare, até o certificado de borda ser emitido |

**Testes executados:** suíte completa da API com **218/218 aprovados** no PostgreSQL real (inclui isolamento entre empresas, autorização, chaves de API, webhooks, monitor de segurança e auditoria só-inclusão), build do web, CI (testes + build das imagens + teste de fumaça) verde.

**Como desfazer (rollback):** cada item é um commit pequeno e reversível (`git revert 866e292` + publicação). No banco: `GRANT UPDATE, DELETE ON audit_logs TO distribuiflow_app` e `ALTER ROLE df_app_test LOGIN`. No servidor, o backup é feito antes de cada publicação.

## 4. Logs de segurança e retenção

- **Eventos de segurança:** linha JSON nos logs da API (`type=security`, severidade, evento, IP, rota **sem parâmetros**, status, empresa, usuário, chave de API, `requestId`). Retenção pela rotação do Docker: cerca de 50 MB por serviço.
- **Auditoria** (`audit_logs`): ações de negócio, logins e falhas, e eventos `security.*` de severidade média e alta. **Não pode ser alterada nem apagada pela aplicação.** Retenção: indefinida; definir política de descarte com o jurídico (LGPD).
- **Nunca são registrados:** senhas, tokens, chaves, segredos e parâmetros de URL. A auditoria mascara automaticamente campos com nomes sensíveis.
- **Correlação:** todo erro 500 traz `errorId` e `requestId`, e o `requestId` volta no cabeçalho `X-Request-Id`.

## 5. Dependências com vulnerabilidade conhecida (aceitas com justificativa)

| Pacote | Gravidade | Por que não é explorável hoje | Correção |
|---|---|---|---|
| `prisma`, `@prisma/config` → `deepmerge-ts` | Alta | Só na ferramenta de linha de comando (migrações), com configuração própria; nenhum dado de usuário passa por ali | Prisma 7 (atualização grande, planejar) |
| `next` → `postcss` 8.4.31 | Alta / moderada | Transformação de CSS na compilação; nenhum CSS de usuário é processado | Next 16 (atualização grande, planejar) |
| `exceljs` → `uuid` 8 | Moderada | Falha só quando quem chama fornece um buffer próprio; o exceljs não faz isso | Acompanhar nova versão do exceljs |

Regra: falha **crítica** barra o CI. Altas e moderadas são analisadas uma a uma e registradas aqui.

## 6. Pendências que dependem de autorização ou decisão do responsável

1. ~~(P0) Endurecer o SSH + fail2ban~~ — **feito em 14/11** (ver §3). Para desfazer: apagar `/etc/ssh/sshd_config.d/00-hardening.conf` e `systemctl reload ssh`. Acesso de emergência: terminal web da Hostinger. Para liberar um IP bloqueado: `fail2ban-client set sshd unbanip <IP>`.
2. **(P0) Ativar o destino da cópia externa** — a cifragem já roda todo dia. Falta: criar a conta (recomendado Backblaze B2, bucket privado com **Object Lock**, chave restrita ao bucket **sem** `deleteFiles`) e rodar `bash scripts/offsite-setup.sh` no terminal web da Hostinger. **Chave privada:** `C:\Users\guimc\DistribuiFlow-chave-backup` — guardar cópia em pendrive e no gerenciador de senhas.
3. ~~(P1) Reiniciar o servidor~~ — **feito em 14/11** (backup antes; de volta em 54 s; kernel 6.8.0-149; todos os serviços e os 3 sites conferidos).
4. ~~(P1) Cloudflare na frente dos domínios~~ — **feito em 14/11**. **Acesso direto à origem fechado (14/11):** os blocos `app.distribuiflow.tech` e `distribuiflow.tech` do Caddy respondem 403 e fecham a conexão para qualquer IP fora da lista do Cloudflare (`@foraDoCloudflare`); o renova não é afetado (por isso não foi feito no firewall). Testado: direto 403, pelo Cloudflare 200, webhook chega, vigia OK. Cópia do Caddyfile anterior em `/root/Caddyfile.antes-fechar-origem-*`. Atenção: o certificado da origem (Let's Encrypt) é renovado pelo Caddy através do Cloudflare (desafio HTTP); se o Cloudflare passar a mostrar erro 526, conferir a renovação. **Não ligar o "Bot Fight Mode"** (bloqueia os webhooks de Asaas, Mercado Pago e iFood). Se a lista de IPs do Cloudflare mudar, atualizar `trusted_proxies` no Caddyfile.
5. **(P2) Firewall de rede da Hostinger** (fora da VPS), só com 22, 80 e 443, como segunda camada além do UFW.
6. **(P2)** Proteção de branch exige GitHub Pro (ou repositório público). Alternativa: disciplina de PR e o CI obrigatório já existente.
7. **(P2)** CSP com nonce (remove `'unsafe-inline'`); atualização planejada para Next 16 e Prisma 7.

## 7. Plano de recuperação de desastres (DR)

| Cenário | Cópia usada | RPO (dados perdidos no pior caso) | RTO (tempo para voltar) |
|---|---|---|---|
| Erro humano, registro apagado ou banco corrompido | Backup diário local (`backups/`, 14 dias) | até 24 h | ~30 min |
| Perda da VPS ou ransomware no servidor | Cópia externa cifrada diária (após ativar o destino) · cópia semanal da Hostinger | 24 h (cópia externa) · até 7 dias (só Hostinger) | 1 a 2 h |

**Cópia externa ativa desde 14/11/2026:** Backblaze B2, bucket `distribuiflow-backups-2611` (US West, privado, criptografia do provedor, Object Lock de 30 dias), envio e conferência OK.

**Risco aceito pelo responsável (14/11/2026):** a chave de aplicação do B2 em uso apareceu numa captura de tela durante a configuração. Por decisão do responsável, ela **não** foi trocada. Atenuantes: a chave só acessa esse bucket; os arquivos estão cifrados com chave que fica fora do servidor (quem tiver a chave do B2 não consegue ler); o Object Lock impede apagar versões por 30 dias. Risco residual: uso de espaço ou cobrança indevida e "ocultação" de arquivos (recuperáveis pelas versões). **Para trocar a qualquer momento:** apagar a chave em Backblaze › Application Keys, criar outra e rodar `bash scripts/offsite-setup.sh`.

**Restaurar a partir da cópia externa:** baixar `distribuiflow-<data>.dump.age` do bucket → `age -d -i chave-privada-backup-distribuiflow.txt -o arquivo.dump distribuiflow-<data>.dump.age` → seguir os passos abaixo a partir do 1.

**Restaurar o banco a partir do backup local** (sem tocar na produção primeiro):
1. `./scripts/restore-test.sh backups/<arquivo>.dump`: valida o arquivo num banco temporário.
2. Parar a API: `docker compose --env-file .env.docker stop api web`.
3. `docker compose --env-file .env.docker exec -T postgres pg_restore -U distribuiflow -d distribuiflow --clean --if-exists --no-owner < backups/<arquivo>.dump`
4. `./scripts/db-app-role.sh` e depois `docker compose --env-file .env.docker up -d api web`.
5. Conferir a saúde, uma venda de teste, o login e a auditoria.

**Teste de restauração:** automático aos domingos (`backups/restore.log`). Feito manualmente em 14/11/2026, com sucesso.

## 8. Resposta a incidentes (inclui ransomware)

**Responsável técnico:** proprietário da plataforma (administrador com 2FA). **Contato:** suporte@distribuiflow.tech. **Escalonamento:**
- Crítico: vazamento entre empresas, dados de clientes expostos, servidor comprometido → ação imediata.
- Alto: conta administrativa comprometida → até 4 h.
- Médio e baixo → próximo dia útil.

1. **Detectar:** e-mail "alerta de segurança", auditoria `security.*`, Painel da plataforma › Saúde, vigia externo do GitHub.
2. **Conter:**
   - bloquear a empresa ou a integração no painel;
   - revogar sessões (trocar a senha revoga todas) e chaves de API;
   - desligar webhooks;
   - se o servidor estiver comprometido: `docker compose stop` e isolar no firewall da Hostinger, **sem apagar nada**.
3. **Preservar evidências** antes de mexer: copiar `docker compose logs`, `audit_logs`, `/var/log/auth.log` e o resultado de `ss`, `ps` e `crontab` para fora do servidor.
4. **Trocar credenciais:** `.env.docker` (banco, `MFA_ENCRYPTION_KEY` com recifragem dos segredos, `PIX_WEBHOOK_SECRET`), tokens no painel das integrações (Asaas, Focus, Mercado Pago, iFood, Meta, Cosmos) e chaves SSH.
5. **Recuperar** a partir de um backup **anterior** ao incidente, verificado (§7), num servidor limpo em caso de ransomware. Nunca pagar resgate.
6. **Verificar integridade:** contagens, últimas vendas e caixa, migrações, isolamento (`rls.spec.ts`) e varredura de segredos.
7. **LGPD:** avaliar com o jurídico a comunicação à ANPD e aos titulares (prazo e critérios do regulamento de incidentes da ANPD) quando houver risco ou dano relevante. Registrar tudo.
8. **Causa-raiz:** documentar no `LOG_CLAUDE.md`, corrigir, criar teste de regressão.

## 9. Plano de pentest autorizado (somente ambientes próprios)

- **Alvo:** cópia de homologação (nunca produção sem janela e autorização por escrito). Sem ataques destrutivos nem testes de carga.
- **Ferramentas sugeridas:** OWASP ZAP (DAST autenticado), Burp Suite, `nuclei` com templates de configuração, `npm audit` e Semgrep (SAST).
- **Roteiro:**
  1. **Autenticação:** força bruta (limites), enumeração, redefinição de senha, MFA.
  2. **Autorização:** troca de IDs entre empresas (BOLA), rotas sem permissão, chaves de API fora do escopo.
  3. **Multiempresa:** RLS e arquivos.
  4. **Injeções** (SQL, NoSQL, comandos, XSS armazenado nos campos de texto).
  5. **Uploads** (tipos falsos, tamanho, nome).
  6. **SSRF** (webhooks e foto por código).
  7. **Sessão** (fixação, roubo, expiração).
  8. **Cabeçalhos e TLS** (SSL Labs).
  9. **Webhooks recebidos** (assinatura e replay).
  10. **Fluxos de negócio** (caixa, estoque e idempotência).
- **Cada achado:** causa → evidência sem segredos → CVSS 3.1/4.0 com contexto → correção → teste de regressão → confirmação → risco residual.

## 10. Checklist antes de cada publicação

- [ ] CI verde (testes, varredura de segredos, dependências críticas, assinaturas).
- [ ] Backup feito antes da publicação (o script de deploy faz).
- [ ] Migração conferida e RLS `t/t` nas tabelas novas com `tenantId`.
- [ ] Tabela nova sem empresa? Justificar (dado público ou da plataforma).
- [ ] Nenhuma rota nova sem `@Perms` (ou `@Public` com limite e validação).
- [ ] Saída: renova 200, app e site 200.
- [ ] Segredos só no `.env.docker` (600) ou cifrados no banco; nunca no código nem no chat.
