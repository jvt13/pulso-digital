#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=lib.sh
. "${SCRIPT_DIR}/lib.sh"

mode="create"
archive=""
target=""
keep_verification=false
while [[ $# -gt 0 ]]; do
  case "$1" in
    --create) mode="create"; shift ;;
    --list) mode="list"; shift ;;
    --retention) mode="retention"; shift ;;
    --verify) mode="verify"; archive=${2:-}; [[ -n ${archive} ]] || die "--verify exige arquivo."; shift 2 ;;
    --restore) mode="restore"; archive=${2:-}; [[ -n ${archive} ]] || die "--restore exige arquivo."; shift 2 ;;
    --target) target=${2:-}; [[ -n ${target} ]] || die "--target exige diretório."; shift 2 ;;
    --keep-verification) keep_verification=true; shift ;;
    *) die "argumento desconhecido: $1." ;;
  esac
done

require_root
require_ubuntu_2404
require_service_user
require_node_runtime
require_release
require_command systemctl
load_env

release=$(current_release)
systemctl is-active --quiet "${SERVICE_NAME}" 2>/dev/null &&
  die "serviço ${SERVICE_NAME} deve permanecer inativo durante o backup."
verify_safe_state
backup_dir="${STATE_ROOT}/backups"
tool="${release}/tools/operational-backup-cli.mjs"
assert_under "${backup_dir}" "${STATE_ROOT}"
if [[ -e ${backup_dir} ]] && { [[ ! -d ${backup_dir} ]] || [[ -L ${backup_dir} ]]; }; then
  die "diretório de backup inválido ou link simbólico: ${backup_dir}."
fi
install -d -o "${SERVICE_USER}" -g "${SERVICE_GROUP}" -m 0700 "${backup_dir}"

if [[ ${mode} == "create" ]]; then
  checkpoint_output=$(run_storage "${release}" checkpoint)
  snapshot_id=$(printf '%s\n' "${checkpoint_output}" | sed -n 's/.*"snapshotId": "\([^"]*\)".*/\1/p' | head -n 1)
  [[ ${snapshot_id} =~ ^[0-9]{8}T[0-9]{9}Z-[a-f0-9]{8}$ ]] ||
    die "checkpoint de backup não confirmado."
  run_with_service_env "${NODE_BIN}" "${tool}" create \
    --root "${release}" --output-dir "${backup_dir}" --snapshot "${snapshot_id}"
  exit 0
fi

if [[ ${mode} == "list" || ${mode} == "retention" ]]; then
  run_with_service_env "${NODE_BIN}" "${tool}" "${mode}" \
    --root "${release}" --backup-dir "${backup_dir}"
  exit 0
fi

assert_under "${archive}" "${backup_dir}"
[[ -f ${archive} && ! -L ${archive} ]] || die "arquivo de backup inválido."
if [[ ${mode} == "verify" ]]; then
  verified_root="${STATE_ROOT}/restore-tests/backup-verify-$(date -u +%Y%m%dT%H%M%SZ)-$$"
else
  [[ -n ${target} ]] || die "--restore exige --target sob ${STATE_ROOT}/restore-tests."
  verified_root=${target}
fi
assert_under "${verified_root}" "${STATE_ROOT}/restore-tests"
[[ ! -e ${verified_root} ]] || die "destino de restauração já existe: ${verified_root}."
[[ ! -L ${STATE_ROOT}/restore-tests ]] || die "restore-tests não pode ser link simbólico."
install -d -o "${SERVICE_USER}" -g "${SERVICE_GROUP}" -m 0700 "${STATE_ROOT}/restore-tests"
command="${mode}"
run_with_service_env "${NODE_BIN}" "${tool}" "${command}" \
  --root "${release}" --archive "${archive}" --target "${verified_root}"
if [[ ${mode} == "verify" && ${keep_verification} == false ]]; then
  rm -rf -- "${verified_root}"
  log "diretório temporário de verificação removido"
else
  log "restauração isolada preservada em ${verified_root}"
fi
