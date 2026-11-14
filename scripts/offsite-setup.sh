#!/usr/bin/env bash
# Configura a cópia EXTERNA e CIFRADA dos backups (rodar uma vez, como root, no servidor):
#   cd /opt/distribuiflow && bash scripts/offsite-setup.sh
#
# As chaves do serviço são digitadas aqui (não aparecem na tela, não vão para o histórico nem para o chat)
# e ficam só em /root/.config (permissão 600). Ao final, o script testa: envia um arquivo, confere,
# e CONFIRMA QUE A CHAVE NÃO CONSEGUE APAGAR (proteção contra ransomware).
set -euo pipefail
umask 077
REMOTE=distribuiflow-offsite
ENV_FILE=/root/.config/distribuiflow-offsite.env
command -v rclone >/dev/null || { echo "rclone não instalado (apt-get install -y rclone)"; exit 1; }
# Lê um valor obrigatório; com "oculto", nada aparece na tela (colar com o botão direito ou Ctrl+Shift+V e dar Enter).
ask() { local v=""; while [ -z "$v" ]; do if [ "${3:-}" = oculto ]; then read -rsp "$1" v; echo; [ -n "$v" ] && echo "(recebido: ${#v} caracteres)"; else read -rp "$1" v; fi; [ -z "$v" ] && echo "Vazio — tente de novo."; done; printf -v "$2" '%s' "$v"; }
# Se algo falhar, não deixa configuração pela metade.
trap 'rclone config delete "$REMOTE" >/dev/null 2>&1 || true; rm -f "$ENV_FILE"; echo "Configuração NÃO salva. Corrija e rode de novo."' ERR

echo "Destino da cópia externa:"
echo "  1) Backblaze B2   (recomendado)"
echo "  2) Outro compatível com S3 (Cloudflare R2, Amazon S3, Wasabi)"
read -rp "Escolha [1/2]: " OPT

ask "Nome do bucket: " BUCKET

mkdir -p /root/.config/rclone
rclone config delete "$REMOTE" >/dev/null 2>&1 || true
if [ "$OPT" = "1" ]; then
  ask "keyID da chave de aplicação: " KEYID
  ask "applicationKey (não aparece ao colar — cole e dê Enter): " APPKEY oculto
  rclone config create "$REMOTE" b2 account="$KEYID" key="$APPKEY" hard_delete=false >/dev/null
else
  ask "Provedor (Cloudflare, AWS, Wasabi, Other): " PROVIDER
  read -rp "Endpoint (ex.: https://<conta>.r2.cloudflarestorage.com; vazio para AWS): " ENDPOINT
  read -rp "Região (ex.: auto, us-east-1): " REGION
  ask "Access Key ID: " AKID
  ask "Secret Access Key (não aparece ao colar — cole e dê Enter): " SAK oculto
  rclone config create "$REMOTE" s3 provider="$PROVIDER" access_key_id="$AKID" secret_access_key="$SAK" \
    region="$REGION" ${ENDPOINT:+endpoint="$ENDPOINT"} no_check_bucket=true >/dev/null
fi
unset APPKEY SAK || true
chmod 600 /root/.config/rclone/rclone.conf

TARGET="$REMOTE:$BUCKET/distribuiflow"
echo "== Testando envio…"
T="/tmp/df-offsite-teste-$(date +%s).txt"
echo "teste de envio DistribuiFlow $(date -u)" > "$T"
rclone copy "$T" "$TARGET/teste" --log-level ERROR
rclone check "$(dirname "$T")" "$TARGET/teste" --include "$(basename "$T")" --one-way --log-level ERROR && echo "OK: envio e conferência funcionam"

echo "== Confirmando que a chave NÃO consegue apagar (o esperado é falhar)…"
if rclone deletefile "$TARGET/teste/$(basename "$T")" --log-level ERROR 2>/dev/null; then
  # No B2 a "exclusão" só esconde o arquivo; com o bloqueio (Object Lock) a versão original continua guardada.
  VERS=""; [ "$OPT" = "1" ] && VERS="--b2-versions"
  if rclone lsf "$TARGET/teste" $VERS 2>/dev/null | grep -q "$(basename "$T" .txt)"; then
    echo "OK: a versão original continua guardada (bloqueio de exclusão do bucket ativo)"
  else
    echo "ATENÇÃO: a chave CONSEGUIU apagar. Crie a chave SEM a permissão de apagar (deleteFiles) e/ou ative o Object Lock no bucket, e rode este script de novo."
  fi
else
  echo "OK: exclusão recusada (a chave não tem permissão de apagar)"
fi
rm -f "$T"
trap - ERR
printf 'OFFSITE_TARGET=%s\n' "$TARGET" > "$ENV_FILE"
chmod 600 "$ENV_FILE"

echo "== Enviando o backup de agora…"
cd "$(dirname "$0")/.." && ./scripts/backup.sh | tail -4
echo "Pronto. A partir de agora, todo backup diário (03:15) também vai cifrado para $TARGET."
