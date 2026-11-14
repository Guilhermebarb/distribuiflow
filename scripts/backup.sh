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

# ---------------------------------------------------------------------------------------------
# Cópia EXTERNA e CIFRADA (proteção contra perda do servidor e ransomware)
#  - Cifra com a CHAVE PÚBLICA (age): o servidor consegue trancar, mas NÃO consegue abrir.
#    A chave privada fica com o responsável, fora do servidor.
#  - Envia ao destino configurado por scripts/offsite-setup.sh (rclone). A chave de envio não tem
#    permissão de apagar e o bucket tem bloqueio de exclusão (Object Lock).
#  - Falha no envio não apaga nem invalida o backup local; fica registrada para a vigia avisar.
RECIPIENT="${BACKUP_RECIPIENT_FILE:-./scripts/backup-recipient.txt}"
OFFSITE_ENV="${OFFSITE_ENV:-/root/.config/distribuiflow-offsite.env}"
STATUS="$BACKUP_DIR/offsite-status"
if command -v age >/dev/null 2>&1 && [ -s "$RECIPIENT" ]; then
  ENC_DIR="$BACKUP_DIR/offsite"
  mkdir -p "$ENC_DIR"
  age -R "$RECIPIENT" -o "$ENC_DIR/$(basename "$FILE").age" "$FILE"
  if [ -n "${UFILE:-}" ] && [ -f "${UFILE:-}" ]; then age -R "$RECIPIENT" -o "$ENC_DIR/$(basename "$UFILE").age" "$UFILE"; fi
  (cd "$ENC_DIR" && sha256sum ./*-"$STAMP"*.age > "checksums-$STAMP.sha256")
  echo "[backup] OK cópia cifrada em $ENC_DIR"
  if [ -f "$OFFSITE_ENV" ] && command -v rclone >/dev/null 2>&1; then
    # shellcheck disable=SC1090
    . "$OFFSITE_ENV"   # define OFFSITE_TARGET (ex.: distribuiflow-offsite:meu-bucket/distribuiflow)
    if rclone copy "$ENC_DIR" "$OFFSITE_TARGET" --include "*-$STAMP*" --immutable --retries 5 --low-level-retries 10 --log-level ERROR \
      && rclone check "$ENC_DIR" "$OFFSITE_TARGET" --include "*-$STAMP*" --one-way --log-level ERROR; then
      date -u +%Y-%m-%dT%H:%M:%SZ > "$STATUS.ok"; rm -f "$STATUS.error"
      echo "[backup] OK cópia externa enviada e conferida ($OFFSITE_TARGET)"
    else
      date -u +%Y-%m-%dT%H:%M:%SZ > "$STATUS.error"
      echo "[backup] ERRO no envio da cópia externa (o backup local está OK)" >&2
    fi
  else
    echo "[backup] AVISO: cópia externa ainda não configurada (rode scripts/offsite-setup.sh)"
  fi
  find "$ENC_DIR" -type f -mtime +7 -print -delete
fi
