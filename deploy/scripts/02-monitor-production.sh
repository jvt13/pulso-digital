#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=lib.sh
. "${SCRIPT_DIR}/lib.sh"

require_root
require_ubuntu_2404
require_service_user
require_node_runtime
require_release
load_env

release=$(current_release)
set +e
run_with_service_env "${NODE_BIN}" "${release}/tools/operational-health.mjs"
status=$?
set -e
if [[ ${status} -eq 4 ]]; then
  die "monitoramento encontrou condição crítica; consulte relatórios/backups antes de operar"
fi
[[ ${status} -eq 0 ]] || die "monitoramento operacional não pôde ser concluído."
log "monitoramento somente leitura concluído"
