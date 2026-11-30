#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=lib.sh
. "${SCRIPT_DIR}/lib.sh"

[[ $# -gt 0 ]] || die "informe os pacotes que seriam instalados."
for package in "$@"; do
  [[ ${package} =~ ^[a-z0-9][a-z0-9+.-]{0,80}$ ]] || die "nome de pacote inválido: ${package}."
done

require_root
require_ubuntu_2404
require_command apt-get
require_command dpkg-query

printf 'Pacotes solicitados:'
printf ' %s' "$@"
printf '\n'
apt-get -s install --no-install-recommends "$@"

printf '\n== needrestart ==\n'
if dpkg-query -W -f='${Status} ${Version}\n' needrestart 2>/dev/null; then
  if [[ -r /etc/needrestart/needrestart.conf ]]; then
    grep -nE '^\s*\$nrconf\{restart\}|override_rc|blacklist' /etc/needrestart/needrestart.conf || true
  fi
  find /etc/needrestart/conf.d /usr/share/needrestart/restart.d \
    -maxdepth 2 -type f -printf '%p\n' 2>/dev/null | sort || true
else
  printf 'needrestart não instalado no ambiente consultado\n'
fi

printf '\n== Serviços que deverão ser comparados ==\n'
if command -v pm2 >/dev/null 2>&1; then pm2 list --no-color || true; fi
systemctl list-units --type=service --state=running --no-pager 2>/dev/null || true
ss -lntup 2>/dev/null || true

printf '\nNenhum pacote foi instalado e nenhum serviço foi reiniciado.\n'
printf 'Na execução real, revisar os hooks acima, manter sessão SSH de recuperação e usar\n'
printf 'NEEDRESTART_MODE=l durante o APT; comparar PM2 e portas imediatamente depois.\n'
