#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=lib.sh
. "${SCRIPT_DIR}/lib.sh"

mode="dry-run"
run_certbot_dry_run=false
while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run) mode="dry-run"; shift ;;
    --confirm) mode="apply"; shift ;;
    --certbot-dry-run) run_certbot_dry_run=true; shift ;;
    *) die "argumento desconhecido: $1." ;;
  esac
done

require_root
require_ubuntu_2404
require_service_user
require_node_runtime
require_release
require_command nginx
require_command systemctl
require_command systemd-analyze
require_command sh
load_env

release=$(current_release)
verify_release_code_trusted "${release}"
systemctl is-active --quiet "${SERVICE_NAME}" 2>/dev/null &&
  die "serviço ${SERVICE_NAME} deve permanecer inativo durante a reconciliação."
unit_source="${release}/deploy/systemd/pulso-digital.service.example"
nginx_source="${release}/deploy/nginx/pulsobit.tech.conf.example"
hook_source="${release}/deploy/letsencrypt/renewal-hooks/deploy/pulsobit-nginx.sh"
if [[ ${TEST_MODE} == "1" ]]; then
  unit_target="${TEST_ROOT}/etc/systemd/system/pulso-digital.service"
  nginx_available="${TEST_ROOT}/etc/nginx/sites-available/pulsobit.tech.conf"
  nginx_enabled="${TEST_ROOT}/etc/nginx/sites-enabled/pulsobit.tech.conf"
  hook_target="${TEST_ROOT}/etc/letsencrypt/renewal-hooks/deploy/pulsobit-nginx.sh"
  config_backup_root="${TEST_ROOT}/etc/pulso-digital/recovery"
else
  unit_target="/etc/systemd/system/pulso-digital.service"
  nginx_available="/etc/nginx/sites-available/pulsobit.tech.conf"
  nginx_enabled="/etc/nginx/sites-enabled/pulsobit.tech.conf"
  hook_target="/etc/letsencrypt/renewal-hooks/deploy/pulsobit-nginx.sh"
  config_backup_root="${CONFIG_ROOT}/recovery"
fi

for source in "${unit_source}" "${nginx_source}" "${hook_source}"; do
  [[ -f ${source} && ! -L ${source} ]] || die "arquivo versionado ausente ou inseguro: ${source}."
done
if [[ -e ${nginx_enabled} && ! -L ${nginx_enabled} ]]; then
  die "${nginx_enabled} deve ser symlink; inspeção manual necessária."
fi
if [[ -L ${nginx_enabled} ]] && [[ $(readlink "${nginx_enabled}") != "../sites-available/pulsobit.tech.conf" ]]; then
  die "${nginx_enabled} aponta para outro arquivo; nenhuma alteração será feita."
fi

changes=()
changed() {
  local source=$1 target=$2 label=$3
  if [[ ! -e ${target} ]] || ! cmp -s "${source}" "${target}"; then
    changes+=("${label}")
  fi
}
changed "${unit_source}" "${unit_target}" "systemd"
changed "${nginx_source}" "${nginx_available}" "nginx"
changed "${hook_source}" "${hook_target}" "certbot-hook"

printf '\n=== Reconciliação de infraestrutura PulsoBit ===\n'
printf 'Release: %s\n' "${release}"
printf 'Systemd: %s\n' "$([[ " ${changes[*]} " == *" systemd "* ]] && printf alterar || printf preservar)"
printf 'Nginx: %s\n' "$([[ " ${changes[*]} " == *" nginx "* ]] && printf alterar || printf preservar)"
printf 'Hook Certbot: %s\n' "$([[ " ${changes[*]} " == *" certbot-hook "* ]] && printf alterar || printf preservar)"
printf 'Firewall, SSH e serviços compartilhados: fora do escopo\n'
printf 'Serviço PulsoBit: não será iniciado nem habilitado\n'
printf '================================================\n'

if [[ ${#changes[@]} -eq 0 ]]; then
  log "configurações já reconciliadas; nenhuma alteração necessária"
  exit 0
fi
if [[ ${mode} == "dry-run" ]]; then
  log "dry-run concluído; nenhuma alteração foi realizada"
  exit 0
fi
[[ -r /dev/tty ]] || die "modo de aplicação exige terminal interativo."
printf 'Digite RECONCILIAR para aplicar as alterações listadas: ' >/dev/tty
IFS= read -r answer </dev/tty
[[ ${answer} == "RECONCILIAR" ]] || die "reconciliação não confirmada."

backup_id="hardening-$(date -u +%Y%m%dT%H%M%SZ)-$$"
backup_dir="${config_backup_root}/${backup_id}"
assert_under "${backup_dir}" "${config_backup_root}"
install -d -m 0700 "${backup_dir}"
unit_preexisting=false
nginx_preexisting=false
hook_preexisting=false
link_created=false
activation_started=false

backup_file() {
  local source=$1 name=$2
  [[ -f ${source} ]] || return 1
  cp --preserve=mode,ownership,timestamps -- "${source}" "${backup_dir}/${name}"
}
restore_file() {
  local backup=$1 target=$2 existed=$3
  if [[ ${existed} == true ]]; then
    install -d -m 0755 "$(dirname "${target}")"
    cp --preserve=mode,ownership,timestamps -- "${backup}" "${target}"
  else
    rm -f -- "${target}"
  fi
}
rollback_all() {
  set +e
  restore_file "${backup_dir}/unit" "${unit_target}" "${unit_preexisting}"
  restore_file "${backup_dir}/nginx" "${nginx_available}" "${nginx_preexisting}"
  restore_file "${backup_dir}/hook" "${hook_target}" "${hook_preexisting}"
  if [[ ${link_created} == true ]]; then rm -f -- "${nginx_enabled}"; fi
  systemd-analyze verify "${unit_target}" >/dev/null 2>&1
  nginx -t >/dev/null 2>&1
  systemctl daemon-reload >/dev/null 2>&1
  systemctl reload nginx >/dev/null 2>&1
  set -e
}
on_error() {
  local status=$?
  trap - EXIT
  if [[ ${activation_started} == true && ${status} -ne 0 ]]; then
    rollback_all
    log "falha durante a ativação; configurações anteriores restauradas"
  fi
  exit "${status}"
}
trap on_error EXIT

if [[ -f ${unit_target} ]]; then unit_preexisting=true; backup_file "${unit_target}" unit; fi
if [[ -f ${nginx_available} ]]; then nginx_preexisting=true; backup_file "${nginx_available}" nginx; fi
if [[ -f ${hook_target} ]]; then hook_preexisting=true; backup_file "${hook_target}" hook; fi

activation_started=true
if [[ ${TEST_MODE} == "1" ]]; then
  install -d -m 0755 "$(dirname "${unit_target}")" "$(dirname "${nginx_available}")" "$(dirname "${nginx_enabled}")" "$(dirname "${hook_target}")"
  install -m 0644 "${unit_source}" "${unit_target}"
  install -m 0644 "${nginx_source}" "${nginx_available}"
  install -m 0755 "${hook_source}" "${hook_target}"
else
  install -d -o root -g root -m 0755 "$(dirname "${unit_target}")" "$(dirname "${nginx_available}")" "$(dirname "${nginx_enabled}")" "$(dirname "${hook_target}")"
  install -o root -g root -m 0644 "${unit_source}" "${unit_target}"
  install -o root -g root -m 0644 "${nginx_source}" "${nginx_available}"
  install -o root -g root -m 0755 "${hook_source}" "${hook_target}"
fi
if [[ ! -L ${nginx_enabled} ]]; then
  ln -s ../sites-available/pulsobit.tech.conf "${nginx_enabled}"
  link_created=true
fi

systemd-analyze verify "${unit_target}"
nginx -t
sh -n "${hook_target}"
if [[ ${run_certbot_dry_run} == true ]]; then
  require_command certbot
  certbot renew --cert-name pulsobit.tech --dry-run --run-deploy-hooks
fi

systemctl daemon-reload
systemctl reload nginx
systemctl is-active --quiet "${SERVICE_NAME}" &&
  die "serviço ${SERVICE_NAME} tornou-se ativo durante a reconciliação."
systemctl is-enabled --quiet "${SERVICE_NAME}" 2>/dev/null &&
  die "serviço ${SERVICE_NAME} está habilitado; esperado disabled."

activation_started=false
trap - EXIT
log "configurações reconciliadas e validadas; backup: ${backup_dir}"
log "serviço permanece parado e desabilitado; firewall e SSH não foram alterados"
