#!/usr/bin/env sh
# Limpeza semanal do Docker no servidor (rodar como root, via cron).
#
# Apaga SOMENTE:
#  - cache de montagem (build) além de MAX_CACHE (as imagens agora são montadas no GitHub; o cache aqui só serve ao plano B e a outros projetos);
#  - imagens SEM contêiner usando-as e com mais de 7 dias (as da última semana ficam para voltar versão).
# NUNCA apaga volumes (bancos de dados), contêineres, nem imagens em uso — de nenhum projeto da VPS.
# Não usar "docker system prune --volumes": esse comando apaga dados.
#
# Cron (diário — em dias de muitas publicações o cache cresce dezenas de GB):
# 30 5 * * * root cd /opt/distribuiflow && ./scripts/docker-cleanup.sh >> monitor/cleanup.log 2>&1
set -u

MAX_CACHE="${MAX_CACHE:-2gb}"
IMAGE_AGE="${IMAGE_AGE:-168h}"

used() { df -P / | awk 'NR==2 {print $5 " usado, " int($4/1048576) " GB livres"}'; }
echo "[$(date '+%Y-%m-%d %H:%M')] início — disco: $(used)"

if ! docker info >/dev/null 2>&1; then
  echo "  Docker parado: limpeza não executada (o vigia tenta religar)"
  exit 0
fi

echo "  cache de montagem (mantém até $MAX_CACHE):"
docker builder prune -f --max-used-space "$MAX_CACHE" 2>&1 | tail -1 | sed 's/^/    /'

echo "  imagens sem uso há mais de $IMAGE_AGE:"
docker image prune -af --filter "until=$IMAGE_AGE" 2>&1 | tail -1 | sed 's/^/    /'

echo "[$(date '+%Y-%m-%d %H:%M')] fim — disco: $(used)"
