#!/usr/bin/env sh
# Vigia interno do DistribuiFlow (rodar no servidor a cada 5 minutos, via cron, como root).
#
#  - Docker parado            → tenta religar (systemctl) e registra.
#  - Contêiner do sistema caído → `docker compose up -d` (sem rebuild) e registra.
#  - API sem resposta, disco cheio, backup atrasado, teste de restauração falhou → registra problema.
#
# Grava o estado em monitor/status.json (lido pela API e mostrado em Painel da plataforma › Saúde,
# que também envia o alerta por e-mail). Se a própria API estiver fora, quem avisa é o vigia
# externo do GitHub (.github/workflows/monitor.yml).
#
# Cron:  */5 * * * * root cd /opt/distribuiflow && ./scripts/watchdog.sh >> monitor/watchdog.log 2>&1
set -u

DIR="${MONITOR_DIR:-./monitor}"
ENV_FILE="${ENV_FILE:-.env.docker}"
BACKUP_DIR="${BACKUP_DIR:-./backups}"
DISK_WARN="${DISK_WARN:-85}"
DISK_CRIT="${DISK_CRIT:-92}"
BACKUP_MAX_HOURS="${BACKUP_MAX_HOURS:-26}"
mkdir -p "$DIR"

NOW="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
rm -f "$DIR/.actions" "$DIR/.problems" "$DIR/.warnings"
add() { # add actions|problems|warnings "texto"
  printf '%s\n' "$2" | tr -d '"\\' >> "$DIR/.$1"
}
arr() { # lista JSON de um tipo
  [ -s "$DIR/.$1" ] && sed 's/.*/"&"/' "$DIR/.$1" | paste -sd, -
}
log() { echo "[$NOW] $*"; }

# 1) Docker
DOCKER_OK=true
if ! docker info >/dev/null 2>&1; then
  DOCKER_OK=false
  log "Docker parado: tentando religar"
  systemctl daemon-reload >/dev/null 2>&1
  systemctl reset-failed docker.service >/dev/null 2>&1
  systemctl restart docker.socket >/dev/null 2>&1
  systemctl start docker.service >/dev/null 2>&1
  sleep 8
  if docker info >/dev/null 2>&1; then
    DOCKER_OK=true; add actions "Docker estava parado e foi religado"
  else
    add problems "Docker parado e não religou: verificar o servidor (systemctl status docker)"
  fi
fi

# 2) Contêineres do sistema
SERVICES_JSON=""
if $DOCKER_OK; then
  RUNNING="$(docker compose --env-file "$ENV_FILE" ps --status running --services 2>/dev/null)"
  MISSING=""
  for s in postgres api web; do
    if printf '%s\n' "$RUNNING" | grep -qx "$s"; then st=true; else st=false; MISSING="$MISSING $s"; fi
    SERVICES_JSON="$SERVICES_JSON${SERVICES_JSON:+,}\"$s\":$st"
  done
  if [ -n "$MISSING" ]; then
    log "Contêineres fora:$MISSING — subindo"
    docker compose --env-file "$ENV_FILE" up -d >/dev/null 2>&1
    sleep 20
    RUNNING="$(docker compose --env-file "$ENV_FILE" ps --status running --services 2>/dev/null)"
    STILL=""
    for s in $MISSING; do printf '%s\n' "$RUNNING" | grep -qx "$s" || STILL="$STILL $s"; done
    if [ -z "$STILL" ]; then add actions "Contêineres religados:$MISSING"; else add problems "Contêineres não sobem:$STILL"; fi
  fi
fi

# 3) API respondendo (inclui o banco)
API_OK=false
for i in 1 2 3; do
  if curl -fs -m 8 http://127.0.0.1:3333/api/health >/dev/null 2>&1; then API_OK=true; break; fi
  sleep 5
done
$API_OK || add problems "API não responde em 127.0.0.1:3333 (o site está fora do ar)"

# 4) Disco
DISK_PCT="$(df -P / | awk 'NR==2 {gsub("%","",$5); print $5}')"
DISK_FREE_GB="$(df -P -BG / | awk 'NR==2 {gsub("G","",$4); print $4}')"
if [ "${DISK_PCT:-0}" -ge "$DISK_CRIT" ]; then add problems "Disco com ${DISK_PCT}% usado (${DISK_FREE_GB} GB livres)"
elif [ "${DISK_PCT:-0}" -ge "$DISK_WARN" ]; then add warnings "Disco com ${DISK_PCT}% usado (${DISK_FREE_GB} GB livres)"; fi

# 5) Backup mais recente
LAST_BACKUP="$(ls -1t "$BACKUP_DIR"/*.dump 2>/dev/null | head -1)"
BACKUP_AT=null; BACKUP_BYTES=null
if [ -n "$LAST_BACKUP" ]; then
  MT="$(stat -c %Y "$LAST_BACKUP")"
  BACKUP_AT="\"$(date -u -d "@$MT" +%Y-%m-%dT%H:%M:%SZ)\""
  BACKUP_BYTES="$(stat -c %s "$LAST_BACKUP")"
  AGE_H=$(( ( $(date +%s) - MT ) / 3600 ))
  [ "$AGE_H" -gt "$BACKUP_MAX_HOURS" ] && add problems "Último backup tem ${AGE_H} horas (esperado: diário)"
else
  add problems "Nenhum backup encontrado em $BACKUP_DIR"
fi

# 6) Último teste de restauração
RESTORE_OK=null; RESTORE_AT=null
if [ -f "$BACKUP_DIR/restore.log" ]; then
  LINE="$(grep -E 'OK|ERRO|FALH' "$BACKUP_DIR/restore.log" | tail -1)"
  RMT="$(stat -c %Y "$BACKUP_DIR/restore.log")"
  RESTORE_AT="\"$(date -u -d "@$RMT" +%Y-%m-%dT%H:%M:%SZ)\""
  if printf '%s' "$LINE" | grep -q 'OK'; then RESTORE_OK=true; else RESTORE_OK=false; add warnings "Último teste de restauração do backup não terminou com OK"; fi
fi

# 7) Cópia externa cifrada (só depois de configurada)
if [ -f /root/.config/distribuiflow-offsite.env ]; then
  if [ -f "$BACKUP_DIR/offsite-status.error" ]; then
    add warnings "A última cópia externa do backup falhou (o backup local está OK). Veja backups/backup.log"
  elif [ -f "$BACKUP_DIR/offsite-status.ok" ]; then
    OK_AT="$(cat "$BACKUP_DIR/offsite-status.ok")"
    OK_H=$(( ( $(date +%s) - $(date -d "$OK_AT" +%s) ) / 3600 ))
    [ "$OK_H" -gt 30 ] && add warnings "A cópia externa do backup está atrasada (${OK_H} horas)"
  else
    add warnings "A cópia externa do backup ainda não foi enviada nenhuma vez"
  fi
fi

TMP="$DIR/status.json.tmp"
cat > "$TMP" <<JSON
{
  "checkedAt": "$NOW",
  "docker": $DOCKER_OK,
  "services": {${SERVICES_JSON}},
  "apiHealthy": $API_OK,
  "diskPercent": ${DISK_PCT:-null},
  "diskFreeGb": ${DISK_FREE_GB:-null},
  "lastBackupAt": $BACKUP_AT,
  "lastBackupBytes": $BACKUP_BYTES,
  "restoreTestAt": $RESTORE_AT,
  "restoreTestOk": $RESTORE_OK,
  "actions": [$(arr actions)],
  "problems": [$(arr problems)],
  "warnings": [$(arr warnings)]
}
JSON
chmod 644 "$TMP"
mv "$TMP" "$DIR/status.json"
{ [ -s "$DIR/.actions" ] || [ -s "$DIR/.problems" ]; } && log "ações: [$(arr actions)] problemas: [$(arr problems)]"
rm -f "$DIR/.actions" "$DIR/.problems" "$DIR/.warnings"
exit 0
