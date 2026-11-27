#!/usr/bin/env bash
# Publicação do DistribuiFlow (rodar no computador de desenvolvimento, com git, gh e a chave SSH).
#
#   scripts/deploy.sh            → usa as imagens montadas no GitHub (workflow "Imagens"); o servidor só baixa e troca
#   scripts/deploy.sh --local    → plano B: monta no próprio servidor (mais lento, pesa no processador)
#
# Passos: confere que o commit está no GitHub e com CI verde → backup → troca API e site → espera saúde
# → reaplica o usuário restrito do banco → confere app, site e os outros sites da VPS.
# Nenhum token fica no servidor: só um link temporário do artefato (expira em ~1 min) é passado na hora.
set -euo pipefail
cd "$(dirname "$0")/.."

HOST="${DEPLOY_HOST:-root@2.25.200.187}"
KEY="${DEPLOY_KEY:-$HOME/.ssh/distribuiflow_deploy}"
DIR=/opt/distribuiflow
MODE="${1:-ci}"
SSH=(ssh -i "$KEY" -o BatchMode=yes "$HOST")

sha="$(git rev-parse HEAD)"
git fetch -q origin main
[ "$(git rev-parse origin/main)" = "$sha" ] || { echo "O commit atual ($sha) não é o que está no GitHub (origin/main). Faça push antes."; exit 1; }
[ -z "$(git status --porcelain --untracked-files=no)" ] || { echo "Há alterações não commitadas. Faça commit e push antes."; exit 1; }
repo="$(gh repo view --json nameWithOwner -q .nameWithOwner)"

wait_run() { # wait_run <workflow> → espera o run do commit atual terminar com sucesso
  local wf="$1" id=""
  for _ in $(seq 1 60); do
    id="$(gh run list --workflow "$wf" --commit "$sha" --limit 1 --json databaseId -q '.[0].databaseId' 2>/dev/null || true)"
    [ -n "$id" ] && break; sleep 10
  done
  [ -n "$id" ] || { echo "Não achei a execução de $wf para $sha"; exit 1; }
  gh run watch "$id" --exit-status >/dev/null || { echo "$wf falhou para $sha — publicação cancelada."; exit 1; }
  echo "$id"
}

echo "==> Conferindo CI (testes) do commit ${sha:0:7}…"
wait_run ci.yml >/dev/null

if [ "$MODE" != "--local" ]; then
  echo "==> Esperando as imagens montadas no GitHub…"
  run="$(wait_run images.yml)"
  art="$(gh api "repos/$repo/actions/runs/$run/artifacts" -q ".artifacts[] | select(.name==\"images-$sha\") | .id")"
  [ -n "$art" ] || { echo "Artefato images-$sha não encontrado"; exit 1; }
fi

echo "==> Enviando configuração e scripts…"
git archive HEAD | "${SSH[@]}" "cd $DIR && tar -x"

if [ "$MODE" != "--local" ]; then
  # Link temporário (assinado, ~1 min) para o servidor baixar o artefato sem token.
  url="$(curl -s -o /dev/null -w '%{redirect_url}' -H "Authorization: Bearer $(gh auth token)" "https://api.github.com/repos/$repo/actions/artifacts/$art/zip")"
  [ -n "$url" ] || { echo "Não consegui o link do artefato"; exit 1; }
  printf '%s' "$url" | "${SSH[@]}" "cd $DIR && bash scripts/deploy-remote.sh images"
else
  "${SSH[@]}" "cd $DIR && bash scripts/deploy-remote.sh build </dev/null"
fi

echo "==> Conferindo os sites…"
ua="Mozilla/5.0 (DistribuiFlow deploy check)"
fail=0
for u in https://app.distribuiflow.tech/login https://distribuiflow.tech/ https://renovacontadores.com.br/; do
  code="$(curl -s -o /dev/null -A "$ua" -w '%{http_code}' "$u")"; echo "   $code $u"; [ "$code" = 200 ] || fail=1
done
[ "$fail" = 0 ] && echo "==> Publicado: ${sha:0:7}" || { echo "ATENÇÃO: algum site não respondeu 200"; exit 1; }
