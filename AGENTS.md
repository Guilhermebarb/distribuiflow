# AGENTS.md — Regras globais do repositório DistribuiFlow

Vale para **qualquer** agente de IA ou CLI que trabalhe aqui. Regras específicas do Claude: [`CLAUDE.md`](CLAUDE.md). Índice do projeto: [`README.md`](README.md). Idioma de trabalho com o usuário: **português (Brasil)**.

## 1. Escopo, indexação modular e ferramentas

- **Zero Context Bloat:** proibido varrer ou carregar o repositório inteiro no contexto principal. Navegue pelo mapa do `README.md` e leia sob demanda: `Grep`/`Glob` com filtro de caminho e tipo, leitura com `offset/limit`. `schema.prisma`, `package-lock.json`, migrações antigas, `dist/`, `node_modules/` e saídas de teste **nunca** são lidos por inteiro.
- Prefira ferramentas dedicadas (Grep, Glob, Read, Edit) a comandos de shell equivalentes. Em edições com aspas complexas no Windows, grave um script em arquivo temporário e execute-o (heredoc com aspas falha no Git Bash).
- **Stack:**
  - API: Node 22, NestJS 11, Prisma 6, PostgreSQL 17 com **Row Level Security** (política `tenant_isolation` em toda tabela com `tenantId`), Zod.
  - Web: Next.js 15 (App Router), React 19, Tailwind 4, TanStack Query.
  - Monorepo npm: `apps/api`, `apps/web`, `packages/shared`. Testes: Jest + Supertest contra Postgres real.
  - Integrações: Asaas (Pix/boleto e assinaturas da plataforma), Focus NFe, Mercado Pago Point (OAuth), WhatsApp Cloud API, iFood Merchant API (polling + webhook), SMTP, BrasilAPI/ViaCEP.
  - Infra: VPS com Docker Compose + Caddy, GitHub Actions (CI e monitor).

## 2. Guardrails críticos de segurança e operação

- **Proibido sem pedido explícito e confirmação do usuário:** `DROP`, `TRUNCATE`, `DELETE`/`UPDATE` em massa, `rm -rf`, `git reset --hard`, `git push --force`, reescrever histórico, `reboot`/`reload` de serviços, apagar volumes/backups, `docker system prune` fora da rotina agendada, rodar o **seed de demonstração em produção**.
- **Outros projetos no mesmo servidor** (renova e o bloco dele no Caddy) **não são tocados**. Depois de publicar, confirme que continua respondendo (renovacontadores.com.br → 200). O price-radar foi removido do servidor em 14/11/2026.
- **Multiempresa:** toda consulta filtra `tenantId`; tabela nova com `tenantId` **precisa** de RLS forçado na migração (há teste que confere). Não use `$transaction([...])` em lote nas rotas de empresa (use `prisma.tx`). Consulta "sem empresa" de propósito: `tenantContext.run({}, async () => await …)`, sempre aguardando dentro do contexto.
- **Migrações:** só adicionar; nunca editar uma migração aplicada. Permissões/perfis novos também entram por migração para as empresas existentes.

### Fluxo obrigatório em duas etapas para alterações críticas

Vale para schema, migração, autenticação, cobrança, fiscal, RLS e publicação.

1. **Pré-checagem:** registre o estado atual (testes passando, `npx tsc --noEmit`, saúde da API, migração mais recente, rotas afetadas).
2. **Execução com pós-checagem imediata:** aplique a alteração e valide na hora contra a pré-checagem (testes, saúde, RLS da tabela nova, outros sites do servidor, CI).

Rotina de publicação: `scripts/deploy.sh`, depois do commit e do push. Ele faz, nesta ordem:
1. confere que o commit está no GitHub e que o CI (testes) passou;
2. usa as imagens montadas no GitHub (workflow "Imagens"); o servidor só baixa por um link temporário, sem token guardado;
3. backup (`scripts/backup.sh`);
4. troca API e web (`up -d --no-build`), esperando a API ficar saudável;
5. `scripts/db-app-role.sh`;
6. conferências do app, do site e dos outros sites da VPS.
Plano B, se o GitHub estiver fora: `scripts/deploy.sh --local` (monta no servidor, com prioridade baixa).
Mudanças no `docker-compose.yml` do PostgreSQL só valem com `up -d postgres` (reinicia o banco por alguns segundos): fazer de madrugada, com backup antes.

### Resiliência de código

- Toda chamada HTTP externa com **timeout explícito** (`AbortSignal.timeout`), erros convertidos em `BusinessError` com mensagem em português e **sem** vazar token ou corpo sensível.
- Webhooks: autenticar (assinatura HMAC ou token) **antes** de interpretar o corpo, responder rápido e ser idempotentes (chave do evento).
- Operações de dinheiro e estoque em transação (`prisma.tx`), com idempotência por chave.
- Rotinas agendadas: desligáveis por variável `*_SCHEDULER=off` e nunca falham a requisição do usuário.

## 3. Automação web e front-end

- Prioridade: **API/SDK oficial** do serviço antes de automatizar navegador.
- Para verificar telas, use o navegador do app ou ferramentas MCP (DOM, acessibilidade, rede, console), de preferência lendo texto ou a árvore de acessibilidade em vez de capturas de tela.
- Documentação de terceiros: ler as páginas oficiais antes de implementar e marcar como "não verificado" o que não estiver escrito lá.

## 4. Gestão de segredos (Zero Hardcoding)

- Credenciais só por variáveis de ambiente (`.env`, `.env.docker` no servidor, `.env.pgtest` local), nunca no código, nos testes reais, nos logs ou na documentação.
- Segredos de produção são **gerados no servidor**. Chaves e tokens de terceiros (Asaas, Focus, Meta, Mercado Pago, iFood) são colados pelo usuário **na tela do sistema**, que os cifra (AES-256-GCM). Nunca peça nem repita um segredo no chat.
- Proibido imprimir senhas, tokens, `DATABASE_URL` com senha ou payloads confidenciais no terminal ou em relatórios.
- Dados pessoais (CPF, telefone, e-mail de clientes) não vão para serviços externos sem necessidade.

## 5. Governança multi-CLI e agentes

- O **agente principal** da sessão é o orquestrador: planeja, consolida resultados e é o único que escreve em disco, executa comandos com efeito e registra log.
- Subagentes ou tarefas paralelas fazem **somente leitura/pesquisa** e devolvem relatório; nunca alteram arquivos de produção.
- Claude Code / Anthropic: siga [`CLAUDE.md`](CLAUDE.md), com log em `agentes/logs/LOG_CLAUDE.md`.
- Outras CLIs: criem `<CLI>.md` na raiz (ex.: `GEMINI.md`, `CODEX.md`) herdando este arquivo, com log dedicado em `agentes/logs/LOG_<CLI>.md`.
- Toda mudança relevante termina com testes, commit descritivo em português e, se publicada, as conferências da rotina acima.
