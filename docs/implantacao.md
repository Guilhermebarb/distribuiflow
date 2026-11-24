# Implantação

## Requisitos do servidor
- Linux (Ubuntu 22.04+/Debian 12) com Docker Engine e Docker Compose v2.
- Mínimo para piloto: 2 vCPU, 4 GB RAM, 40 GB SSD. O PostgreSQL pode ser gerenciado (RDS, Cloud SQL, Neon, Supabase etc.).
- Domínio próprio apontando para o servidor e certificado HTTPS (automático com Caddy).

## Ambientes
Use instalações **separadas** para desenvolvimento, homologação e produção, cada uma com seu banco, `.env.docker` e segredos. Nunca rode testes nem o seed de demonstração no banco de produção (o seed recusa `NODE_ENV=production`).

## Passo a passo (Docker Compose)

```bash
git clone <repositório> /opt/distribuiflow && cd /opt/distribuiflow
cp .env.docker.example .env.docker
# Edite .env.docker: POSTGRES_PASSWORD, PIX_WEBHOOK_SECRET (aleatórios e longos),
# WEB_ORIGIN/APP_PUBLIC_URL=https://erp.suaempresa.com.br, MAIL_* (SMTP), COOKIE_SECURE=true
docker compose --env-file .env.docker up -d --build
docker compose --env-file .env.docker ps
docker compose --env-file .env.docker logs -f api
```

A API aplica as migrações pendentes ao iniciar (`prisma migrate deploy`). O primeiro acesso é pelo **Cadastrar empresa** em `/cadastro`.

Gerar segredos:
```bash
openssl rand -base64 36
```

### Administrador da plataforma
Depois de cadastrar seu usuário, promova-o diretamente no banco (operação manual e rara, sem rota pública):
```bash
docker compose --env-file .env.docker exec postgres psql -U distribuiflow -d distribuiflow \
  -c "UPDATE users SET \"isPlatformAdmin\" = true WHERE email = 'voce@suaempresa.com.br';"
```

## HTTPS (proxy reverso)
O serviço `web` escuta na porta 3000. Coloque um proxy HTTPS na frente. Exemplo com **Caddy** (certificado automático):

```caddyfile
erp.suaempresa.com.br {
    encode gzip
    reverse_proxy localhost:3000
}
```

- `COOKIE_SECURE=true` é obrigatório em produção (a API recusa iniciar sem ele com `NODE_ENV=production`).
- Não exponha a porta 3333 (API) nem a 5432 (PostgreSQL) para a internet. O compose já as liga somente a `127.0.0.1`.
- Webhooks do Pix chegam em `https://erp.suaempresa.com.br/api/webhooks/pix/<provedor>`.

## Variáveis de ambiente
Referência completa e comentada: [`.env.example`](../.env.example) (desenvolvimento) e [`.env.docker.example`](../.env.docker.example) (compose).

| Variável | Obrigatória | Descrição |
|---|---|---|
| `DATABASE_URL` | sim | Conexão PostgreSQL (o compose monta automaticamente) |
| `POSTGRES_PASSWORD` | sim (compose) | Senha do banco |
| `PIX_WEBHOOK_SECRET` | sim | Segredo HMAC dos webhooks Pix (≥ 16 caracteres) |
| `MFA_ENCRYPTION_KEY` | sim | 32 bytes (`openssl rand -hex 32`) que cifram os segredos do 2FA. Guarde com os backups: sem ela, o 2FA de todos precisa ser refeito |
| `WEB_ORIGIN`, `APP_PUBLIC_URL` | sim | URL pública (CORS e links de e-mail) |
| `COOKIE_SECURE` | sim em produção | `true` com HTTPS |
| `MAIL_PROVIDER`, `SMTP_*`, `MAIL_FROM` | recomendado | E-mail transacional |
| `SESSION_TTL_HOURS` | não | Duração da sessão (padrão 12) |
| `LIFECYCLE_SCHEDULER` | não | `off` desliga as mensagens automáticas do teste grátis (boas-vindas, lembrete dos primeiros passos, fim do teste, "sentimos sua falta"). Só rodam com e-mail real (SMTP) ligado |
| `RATE_LIMIT_PER_MIN` | não | Limite global por IP (padrão 300) |
| `TRUST_PROXY` | não | Proxies na frente da API (compose: 2 = proxy HTTPS + Next). Ajuste se houver CDN/balanceador extra |
| `LOOKUP_PROVIDER` | não | `off` desliga consulta CNPJ/CEP |
| `EXPOSE_DOCS` | não | `true` publica `/api/docs` em produção |
| `FISCAL_PROVIDER`, `PIX_PROVIDER` | não | `test` / `sandbox` até integrar provedores reais |

## Atualização de versão
```bash
git pull
docker compose --env-file .env.docker up -d --build   # migrações aplicadas automaticamente
```
Faça um backup **antes** de atualizar.

## Backups
- `scripts/backup.sh`: `pg_dump` em formato custom, com checksum SHA-256 e retenção (`KEEP_DAYS`, padrão 14).
- `scripts/restore-test.sh`: restaura o backup mais recente num banco temporário, compara contagens com produção e remove o banco temporário.

```cron
0 3 * * *  cd /opt/distribuiflow && ./scripts/backup.sh >> backups/backup.log 2>&1
0 5 * * 0  cd /opt/distribuiflow && ./scripts/restore-test.sh >> backups/restore.log 2>&1
```

**Obrigatório:** copie os backups para fora do servidor (bucket S3/R2/Backblaze com versionamento, ou outro provedor) e acompanhe os logs. Com banco gerenciado, ative também o PITR (recuperação ponto a ponto) do provedor.

### Usuário restrito do banco (isolamento por empresa)
1. No `.env.docker`, defina `APP_DB_PASSWORD` (só letras e números): `echo "APP_DB_PASSWORD=$(openssl rand -hex 24)" >> .env.docker`.
2. Com o Postgres no ar, rode `./scripts/db-app-role.sh` (cria o usuário `distribuiflow_app` e as permissões). Rode de novo a cada deploy.
3. Suba a API: ela migra com o dono e roda com o usuário restrito.

### Fotos e arquivos enviados
As fotos de produto ficam em `./uploads` (volume `UPLOAD_DIR=/app/uploads` da API). Antes do primeiro deploy: `mkdir -p uploads && chown 1000:1000 uploads` (usuário `node` do contêiner). O `scripts/backup.sh` gera também `uploads-AAAAMMDD-HHMMSS.tar.gz` com a mesma retenção. Restaurar: `tar -xzf backups/uploads-….tar.gz -C /opt/distribuiflow`.

## Monitoramento
Três camadas, todas com aviso por e-mail:
1. **Vigia externo** (`.github/workflows/monitor.yml`): o GitHub Actions confere a cada 10 min, de fora, `GET /api/health` (inclui o banco), a tela `/login` e a validade do certificado HTTPS (mínimo 14 dias). Falha gera o e-mail "Run failed" do GitHub. Pode ser executado à mão em *Actions › Monitor › Run workflow*.
2. **Vigia interno** (`scripts/watchdog.sh`, cron a cada 5 min em `/etc/cron.d/distribuiflow-watchdog`): religa o Docker e os contêineres caídos, confere a API local, disco (aviso ≥ 85%, problema ≥ 92%), backup com mais de 26 h e o último teste de restauração. Grava `monitor/status.json`, que a API lê (volume somente leitura).
3. **Saúde na aplicação** (*Painel da plataforma › Saúde*): API, banco, estado do servidor e **erros internos (HTTP 500) agrupados** por impressão digital, com contagem e o mesmo código (`errorId`) que o usuário vê. A cada 10 min envia um único e-mail aos administradores da plataforma com erros novos, problemas do servidor (no máximo a cada 6 h por problema), vigia parado há mais de 20 min e correções automáticas feitas. Botões "Verificar agora" e "Testar e-mail de alerta".

Limpeza semanal do Docker (`scripts/docker-cleanup.sh`, domingo 05:30, depois do teste de restauração): mantém no máximo 5 GB de cache de montagem e apaga imagens sem uso há mais de 7 dias. Nunca apaga volumes (bancos), contêineres ou imagens em uso — de nenhum projeto da VPS. Log em `monitor/cleanup.log`.
```bash
echo '30 5 * * * root cd /opt/distribuiflow && ./scripts/docker-cleanup.sh >> monitor/cleanup.log 2>&1' > /etc/cron.d/distribuiflow-cleanup
```

Instalação do vigia interno no servidor:
```bash
echo '*/5 * * * * root cd /opt/distribuiflow && ./scripts/watchdog.sh >> monitor/watchdog.log 2>&1' > /etc/cron.d/distribuiflow-watchdog
```

## CI
`.github/workflows/ci.yml`: build e testes do pacote compartilhado, typecheck, testes da API contra **PostgreSQL 17 real**, build do frontend e das imagens Docker. Rode em todo push e pull request.
