#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
TEST_ROOT=$(mktemp -d /tmp/pulso-deploy-test.audit.XXXXXX)
cleanup() {
  [[ ${TEST_ROOT} == /tmp/pulso-deploy-test.* ]] || exit 1
  rm -rf -- "${TEST_ROOT}"
}
trap cleanup EXIT

export PULSO_DEPLOY_TEST_MODE=1
export PULSO_DEPLOY_TEST_ROOT="${TEST_ROOT}"
export PULSO_DEPLOY_TEST_USER="$(id -un)"

APP_ROOT="${TEST_ROOT}/opt/pulso-digital"
STATE_ROOT="${TEST_ROOT}/var/lib/pulso-digital"
CONFIG_ROOT="${TEST_ROOT}/etc/pulso-digital"
WEB_ROOT="${TEST_ROOT}/var/www/pulso-digital"
RELEASE="${APP_ROOT}/releases/1.9.0-rc.1"
NODE_ROOT="${APP_ROOT}/runtime/node-v24.22.3-linux-x64"
SECRET_MARKER="audit-must-never-print-this-value"

install -d -m 0755 "${APP_ROOT}" "${APP_ROOT}/releases" \
  "${RELEASE}/tools" "${RELEASE}/src/storage" "${RELEASE}/content" "${RELEASE}/public/assets" \
  "${RELEASE}/deploy/scripts" "${RELEASE}/site" \
  "${NODE_ROOT}/bin" "${NODE_ROOT}/lib/node_modules/npm/bin" \
  "${APP_ROOT}/venv/bin" "${TEST_ROOT}/bin"
install -d -m 0750 "${STATE_ROOT}" "${CONFIG_ROOT}" "${WEB_ROOT}"
install -d -m 0700 "${STATE_ROOT}/backups"
printf '{"name":"pulso-digital","version":"1.9.0-rc.1"}\n' >"${RELEASE}/package.json"
printf '{"environments":{}}\n' >"${RELEASE}/site/environments.json"
cp "${REPO_ROOT}/deploy/scripts/lib.sh" "${REPO_ROOT}/deploy/scripts/01-audit-production-security.sh" \
  "${RELEASE}/deploy/scripts/"
ln -s "${RELEASE}" "${APP_ROOT}/current"
cat >"${NODE_ROOT}/bin/node" <<'STUB'
#!/usr/bin/env python3
import json
import sys
if len(sys.argv) > 1 and sys.argv[1] == "--version":
    print("v24.22.3")
    raise SystemExit(0)
if len(sys.argv) > 2 and sys.argv[1] == "-e" and "process.argv[1]" in sys.argv[2]:
    print(json.load(open(sys.argv[3], encoding="utf-8"))["name"], end="")
    raise SystemExit(0)
print('{"ok":true,"status":"ok","findings":[]}')
STUB
chmod 0755 "${NODE_ROOT}/bin/node"
ln -s node "${NODE_ROOT}/bin/npm"
touch "${NODE_ROOT}/lib/node_modules/npm/bin/npm-cli.js"
ln -s /usr/bin/python3 "${APP_ROOT}/venv/bin/python"
touch "${RELEASE}/tools/verify-safe-state.mjs" "${RELEASE}/tools/operational-health.mjs"

(
  umask 027
  cat >"${CONFIG_ROOT}/pulso.env" <<EOF
PULSO_STORAGE_KEY=${SECRET_MARKER}
PULSO_DATA_ROOT=${STATE_ROOT}
PULSO_PYTHON_BIN=${APP_ROOT}/venv/bin/python
EOF
)
chmod 0640 "${CONFIG_ROOT}/pulso.env"

for command in systemctl nginx systemd-analyze ss ufw nft iptables sshd certbot swapon; do
  cat >"${TEST_ROOT}/bin/${command}" <<STUB
#!/bin/sh
case "${command}:\${1:-}" in
  systemctl:is-active) exit 0 ;;
  systemctl:is-enabled) exit 1 ;;
esac
exit 0
STUB
  chmod 0755 "${TEST_ROOT}/bin/${command}"
done
export PATH="${TEST_ROOT}/bin:${PATH}"

output=$(
  /bin/bash "${RELEASE}/deploy/scripts/01-audit-production-security.sh" 2>&1 ||
    true
)
printf '%s\n' "${output}"
printf '%s\n' "${output}" | grep -q 'security_audit_findings='
if printf '%s\n' "${output}" | grep -q "${SECRET_MARKER}"; then
  printf 'Segredo foi exposto pelo diagnóstico.\n' >&2
  exit 1
fi
printf 'SECURITY_AUDIT_SIMULATION_OK\n'
