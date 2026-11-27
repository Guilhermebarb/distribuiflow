#!/usr/bin/env bash
# Parte da publicação que roda NO SERVIDOR (chamada por scripts/deploy.sh). Não rodar à mão sem motivo.
#   deploy-remote.sh images   → lê do stdin o link temporário do artefato, baixa e carrega as imagens prontas
#   deploy-remote.sh build    → plano B: monta as imagens aqui mesmo (com prioridade baixa)
set -euo pipefail
cd "$(dirname "$0")/.."
C="docker compose --env-file .env.docker"
MODE="${1:?images|build}"

if [ "$MODE" = images ]; then
  IFS= read -r URL || true
  [ -n "${URL:-}" ] || { echo "Link do artefato não recebido"; exit 1; }
  TMP="$(mktemp -d /tmp/df-images.XXXXXX)"
  trap 'rm -rf "$TMP"' EXIT
  echo "[servidor] baixando imagens…"
  curl -fsSL --retry 3 -o "$TMP/images.zip" "$URL"
  unset URL
  python3 - "$TMP" <<'PY'
import sys, zipfile, os
d = sys.argv[1]
with zipfile.ZipFile(os.path.join(d, 'images.zip')) as z:
    z.extractall(d)
PY
  (cd "$TMP" && sha256sum -c SHA256SUMS)
fi

echo "[servidor] backup…"
./scripts/backup.sh </dev/null

if [ "$MODE" = images ]; then
  echo "[servidor] carregando imagens…"
  gunzip -c "$TMP/api.tar.gz" | docker load
  gunzip -c "$TMP/web.tar.gz" | docker load
  $C up -d --no-build api web
else
  nice -n 19 $C build api web
  $C up -d api web
fi

echo "[servidor] esperando a API ficar saudável…"
for _ in $(seq 1 40); do
  [ "$(docker inspect -f '{{.State.Health.Status}}' distribuiflow-api-1 2>/dev/null)" = healthy ] && break
  sleep 3
done
[ "$(docker inspect -f '{{.State.Health.Status}}' distribuiflow-api-1)" = healthy ] || { echo "API não ficou saudável"; exit 1; }
./scripts/db-app-role.sh </dev/null
echo "[servidor] ok"
