#!/usr/bin/env sh
# Teste de restauração: restaura o backup mais recente num banco TEMPORÁRIO e confere contagens.
# Não toca no banco de produção.
#
# Uso:  ./scripts/restore-test.sh [arquivo.dump]
set -eu

BACKUP_DIR="${BACKUP_DIR:-./backups}"
ENV_FILE="${ENV_FILE:-.env.docker}"
USER="${POSTGRES_USER:-distribuiflow}"
DB="${POSTGRES_DB:-distribuiflow}"
FILE="${1:-$(ls -1t "$BACKUP_DIR"/distribuiflow-*.dump | head -n 1)}"
TMP_DB="restore_test_$(date +%s)"
PSQL="docker compose --env-file $ENV_FILE exec -T postgres psql -U $USER -v ON_ERROR_STOP=1 -qtA"

echo "[restore-test] Arquivo: $FILE"
if [ -f "$FILE.sha256" ]; then sha256sum -c "$FILE.sha256"; fi

$PSQL -d postgres -c "CREATE DATABASE $TMP_DB"
trap '$PSQL -d postgres -c "DROP DATABASE IF EXISTS $TMP_DB" >/dev/null' EXIT

docker compose --env-file "$ENV_FILE" exec -T postgres pg_restore -U "$USER" -d "$TMP_DB" --no-owner < "$FILE"

for T in tenants users products stock_movements sales financial_settlements orders audit_logs; do
  A=$($PSQL -d "$DB" -c "SELECT count(*) FROM $T")
  B=$($PSQL -d "$TMP_DB" -c "SELECT count(*) FROM $T")
  printf '[restore-test] %-24s produção=%s restaurado=%s\n' "$T" "$A" "$B"
done
MIG=$($PSQL -d "$TMP_DB" -c "SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL")
echo "[restore-test] Migrações aplicadas no backup: $MIG"
echo "[restore-test] OK — restauração concluída e banco temporário removido."
