#!/usr/bin/env sh
# Backup do PostgreSQL do DistribuiFlow (formato custom do pg_dump, comprimido) com retenção.
#
# Uso (no servidor, com o docker compose em execução):
#   ./scripts/backup.sh                  # grava em ./backups
#   BACKUP_DIR=/mnt/backups KEEP_DAYS=30 ./scripts/backup.sh
#
# Agende diariamente (cron):  0 3 * * *  cd /opt/distribuiflow && ./scripts/backup.sh >> backups/backup.log 2>&1
# IMPORTANTE: copie os arquivos para FORA do servidor (S3/R2/Backblaze, outro datacenter) e
# execute scripts/restore-test.sh periodicamente — backup sem restauração testada não é backup.
set -eu
# Backups contêm dados de clientes: só o administrador do servidor lê (arquivos 600, pasta 700).
umask 077

BACKUP_DIR="${BACKUP_DIR:-./backups}"
KEEP_DAYS="${KEEP_DAYS:-14}"
ENV_FILE="${ENV_FILE:-.env.docker}"
DB="${POSTGRES_DB:-distribuiflow}"
USER="${POSTGRES_USER:-distribuiflow}"
STAMP="$(date +%Y%m%d-%H%M%S)"
FILE="$BACKUP_DIR/distribuiflow-$STAMP.dump"

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"
docker compose --env-file "$ENV_FILE" exec -T postgres pg_dump -U "$USER" -d "$DB" --format=custom --compress=6 --no-owner > "$FILE"

SIZE=$(wc -c < "$FILE")
if [ "$SIZE" -lt 1024 ]; then
  echo "[backup] ERRO: arquivo muito pequeno ($SIZE bytes): $FILE" >&2
  exit 1
fi
sha256sum "$FILE" > "$FILE.sha256"
echo "[backup] OK $FILE ($SIZE bytes)"

# Fotos e arquivos enviados pelas empresas (pasta ./uploads, se existir)
UPLOAD_DIR="${UPLOAD_DIR:-./uploads}"
if [ -d "$UPLOAD_DIR" ]; then
  UFILE="$BACKUP_DIR/uploads-$STAMP.tar.gz"
  tar -czf "$UFILE" -C "$(dirname "$UPLOAD_DIR")" "$(basename "$UPLOAD_DIR")"
  echo "[backup] OK $UFILE ($(wc -c < "$UFILE") bytes, $(find "$UPLOAD_DIR" -type f | wc -l) arquivos)"
fi

# Retenção local
find "$BACKUP_DIR" -name 'distribuiflow-*.dump*' -type f -mtime +"$KEEP_DAYS" -print -delete
find "$BACKUP_DIR" -name 'uploads-*.tar.gz' -type f -mtime +"$KEEP_DAYS" -print -delete
