#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=lib.sh
. "${SCRIPT_DIR}/lib.sh"

require_root
require_ubuntu_2404
require_service_user
require_node_runtime
require_command systemctl
require_release
load_env

release=$(current_release)
failures=0
section() {
  printf '\n== %s ==\n' "$1"
}
check_path() {
  local path=$1 expected_mode=$2 mode owner group
  if [[ ! -e ${path} ]]; then
    printf 'AUSENTE %s\n' "${path}"
    failures=$((failures + 1))
    return
  fi
  read -r owner group mode <<<"$(stat -c '%U %G %a' "${path}")"
  printf '%s %s:%s %s\n' "${path}" "${owner}" "${group}" "${mode}"
  [[ ${mode} == "${expected_mode}" ]] || {
    printf 'ATENCAO modo esperado %s em %s\n' "${expected_mode}" "${path}"
    failures=$((failures + 1))
  }
}

section "Sistema e recursos"
cat /etc/os-release
uname -srm
printf 'data=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
free -b
df -B1 /
df -i /
swapon --show=NAME,TYPE,SIZE,USED,PRIO --noheadings 2>/dev/null || true

section "Usuário e grupo"
getent passwd "${SERVICE_USER}"
getent group "${SERVICE_GROUP}"
id "${SERVICE_USER}"

section "Permissões essenciais"
check_path "${APP_ROOT}" 755
check_path "${RELEASES_ROOT}" 755
check_path "${STATE_ROOT}" 750
check_path "${STATE_ROOT}/backups" 700
check_path "${CONFIG_ROOT}" 750
check_path "${WEB_ROOT}" 750
check_path "${ENV_FILE}" 640

printf 'ambiente (nomes apenas):\n'
sed -n 's/^\([A-Za-z_][A-Za-z0-9_]*\)=.*/\1=<redacted>/p' "${ENV_FILE}" | sort -u

section "Links e arquivos privados"
find "${STATE_ROOT}" "${CONFIG_ROOT}" "${WEB_ROOT}" -xdev -type l -printf '%p -> %l\n' 2>/dev/null || true
if find "${WEB_ROOT}" -type f |
  grep -Eq '\.(sqlcipher|sqlite|db|sql|log|env|key|pem|p12|pfx|md)$'; then
  printf 'ATENCAO extensão privada encontrada no web root\n'
  failures=$((failures + 1))
fi

section "Escrita do serviço"
for path in "${STATE_ROOT}" "${release}/content" "${release}/public" "${release}/public/assets" "${WEB_ROOT}"; do
  [[ -d ${path} && ! -L ${path} ]] || {
    printf 'ATENCAO diretório inseguro ou ausente: %s\n' "${path}"
    failures=$((failures + 1))
    continue
  }
  run_as_service test -w "${path}" || {
    printf 'ATENCAO sem escrita Unix: %s\n' "${path}"
    failures=$((failures + 1))
  }
done
find "${release}" -xdev -group "${SERVICE_GROUP}" -perm -0020 \
  ! -path "${release}/content/*" ! -path "${release}/public/*" -printf 'GRUPO_ESCRITA %p\n' 2>/dev/null || true

section "Portas e serviços"
ss -lntupH 2>/dev/null || ss -lntup || true
systemctl list-units --type=service --state=running --no-pager 2>/dev/null || true
for unit in nginx postgresql certbot.timer "${SERVICE_NAME}"; do
  printf '%s active=%s enabled=%s\n' \
    "${unit}" \
    "$(systemctl is-active "${unit}" 2>/dev/null || true)" \
    "$(systemctl is-enabled "${unit}" 2>/dev/null || true)"
done

section "Firewall"
if command -v ufw >/dev/null 2>&1; then ufw status verbose || true; else printf 'ufw ausente\n'; fi
if command -v nft >/dev/null 2>&1; then
  printf 'nftables_rules=%s\n' "$(nft -nn list ruleset 2>/dev/null | grep -cve '^[[:space:]]*$' || true)"
fi
if command -v iptables >/dev/null 2>&1; then
  printf 'iptables_v4_rules=%s\n' "$(iptables -S 2>/dev/null | grep -c '^-A' || true)"
fi

section "SSH efetivo"
if command -v sshd >/dev/null 2>&1 && sshd -T >/dev/null 2>&1; then
  sshd -T |
    grep -E '^(port|permitrootlogin|passwordauthentication|pubkeyauthentication|kbdinteractiveauthentication|x11forwarding|allowtcpforwarding|listenaddress) ' |
    sort || true
else
  printf 'sshd -T indisponível sem expor chaves\n'
fi

section "Nginx e certificados"
nginx -v 2>&1 || true
nginx -t || {
  printf 'ATENCAO nginx -t falhou\n'
  failures=$((failures + 1))
}
find /etc/nginx/sites-enabled -maxdepth 1 -type l -printf '%f -> %l\n' 2>/dev/null | sort || true
if command -v certbot >/dev/null 2>&1; then certbot certificates 2>/dev/null || true; fi
systemctl list-timers certbot.timer --no-pager 2>/dev/null || true

section "Systemd"
systemd-analyze verify "/etc/systemd/system/${SERVICE_NAME}.service" || {
  printf 'ATENCAO unidade systemd inválida\n'
  failures=$((failures + 1))
}
systemctl show "${SERVICE_NAME}" \
  -p ActiveState -p UnitFileState -p MemoryMax -p CPUWeight -p NoNewPrivileges \
  -p ProtectSystem -p ReadWritePaths 2>/dev/null || true

section "Agendamentos"
systemctl list-timers --all --no-pager 2>/dev/null || true
find /etc/cron.d -maxdepth 1 -type f -printf '%f\n' 2>/dev/null | sort || true

section "PulsoBit operacional"
run_storage "${release}" verify
run_with_service_env "${NODE_BIN}" "${release}/tools/verify-safe-state.mjs" "${release}"
run_with_service_env "${NODE_BIN}" "${release}/tools/operational-health.mjs" ||
  [[ $? -eq 4 ]] || {
    printf 'ATENCAO monitoramento operacional falhou\n'
    failures=$((failures + 1))
  }

section "Resultado"
printf 'security_audit_findings=%s\n' "${failures}"
printf 'Nenhuma configuração foi alterada.\n'
[[ ${failures} -eq 0 ]] || exit 4
