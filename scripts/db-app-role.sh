#!/usr/bin/env sh
# Cria/atualiza o usuário do banco com que o SISTEMA conecta: sem superpoderes e sem permissão
# de ignorar as regras por empresa (RLS). O dono do banco fica só para migrações e backup.
#
# Uso (no servidor, com o docker compose no ar):  ./scripts/db-app-role.sh
# Lê APP_DB_PASSWORD do .env.docker (só letras e números; gere com: openssl rand -hex 24).
# Idempotente: rodar a cada deploy (reaplica permissões em tabelas novas).
set -eu
cd "$(dirname "$0")/.."
ENV_FILE="${ENV_FILE:-.env.docker}"
APP_USER="${APP_DB_USER:-distribuiflow_app}"
if [ -z "${APP_DB_PASSWORD:-}" ] && [ -f "$ENV_FILE" ]; then APP_DB_PASSWORD="$(grep -E '^APP_DB_PASSWORD=' "$ENV_FILE" | cut -d= -f2-)"; fi
: "${APP_DB_PASSWORD:?Defina APP_DB_PASSWORD no .env.docker (openssl rand -hex 24)}"
case "$APP_DB_PASSWORD" in *[!A-Za-z0-9]*) echo "APP_DB_PASSWORD deve ter só letras e números" >&2; exit 1 ;; esac
case "$APP_USER" in *[!a-z0-9_]*) echo "APP_DB_USER inválido" >&2; exit 1 ;; esac
sed -e "s/__APP_USER__/$APP_USER/g" -e "s/__APP_PASSWORD__/$APP_DB_PASSWORD/g" scripts/db-app-role.sql.tpl \
  | docker compose --env-file "$ENV_FILE" exec -T postgres sh -c 'psql -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' >/dev/null
echo "[db-app-role] usuário $APP_USER pronto"
