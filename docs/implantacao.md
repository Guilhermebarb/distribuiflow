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

## Monitoramento
- Saúde: `GET /api/health` (verifica o banco). Configure um monitor externo (UptimeRobot, Better Stack…) a cada 1 minuto.
- Logs: JSON por linha na saída padrão dos containers. Envie para um agregador (Loki, Better Stack, Datadog, CloudWatch). Erros 500 registram um `errorId`, que também aparece para o usuário.
- Pendência: integração com rastreamento de erros (ex.: Sentry) — ver [pendências](pendencias.md).
- Alertas recomendados: health falhando, taxa de 5xx, disco acima de 80%, backup sem arquivo novo em 26h.

## CI
`.github/workflows/ci.yml`: build e testes do pacote compartilhado, typecheck, testes da API contra **PostgreSQL 17 real**, build do frontend e das imagens Docker. Rode em todo push e pull request.
