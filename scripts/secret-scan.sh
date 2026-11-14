#!/usr/bin/env sh
# Varredura de segredos no código versionado (roda no CI a cada envio e pode rodar à mão).
# Procura formatos conhecidos de chaves e tokens. Encontrou → falha, mostrando só arquivo e linha (nunca o valor).
#
# Uso:  ./scripts/secret-scan.sh            (arquivos atuais)
#       ./scripts/secret-scan.sh --history  (todo o histórico do git)
set -eu
P='(AKIA[0-9A-Z]{16}|-----BEGIN (RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY|\$aact_(prod|hmlg)?[A-Za-z0-9_]{20,}|APP_USR-[0-9]{6,}-[0-9a-f]{6,}|sk_live_[0-9a-zA-Z]{20,}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|xox[baprs]-[A-Za-z0-9-]{20,}|EAA[A-Za-z0-9]{60,}|AIza[0-9A-Za-z_-]{35}|dfk_[A-Za-z0-9_-]{30,}|whsec_[0-9a-f]{40,}|postgres(ql)?://[^:@/ ]+:[^@/ ]{12,}@[a-z0-9.-]+\.(com|net|io|br|cloud|tech))'
EXCLUDE=':(exclude)package-lock.json'
# Valores fictícios de teste (sequências de zeros) não contam como segredo.
FAKE='0{16,}'
if [ "${1:-}" = "--history" ]; then
  HITS=$(git log --all -p -G"$P" --pretty=format:'commit %h' -- . "$EXCLUDE" | grep -E "^commit |^\+.*$P" | grep -vE "$FAKE" | grep -B1 -E "^\+" | grep "^commit" || true)
else
  HITS=$(git grep -nIE "$P" -- . "$EXCLUDE" | grep -vE "$FAKE" | cut -d: -f1,2 || true)
fi
if [ -n "$HITS" ]; then
  echo "[secret-scan] POSSÍVEL SEGREDO VERSIONADO em:" >&2
  echo "$HITS" >&2
  echo "[secret-scan] Remova o valor, troque a credencial no provedor (ela deve ser considerada vazada) e use variável de ambiente." >&2
  exit 1
fi
echo "[secret-scan] OK — nenhum segredo conhecido encontrado."
