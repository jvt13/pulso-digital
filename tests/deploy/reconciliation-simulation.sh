#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
TEST_ROOT=$(mktemp -d /tmp/pulso-deploy-test.reconcile.XXXXXX)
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
RELEASE="${APP_ROOT}/releases/1.9.0-rc.1"
NODE_ROOT="${APP_ROOT}/runtime/node-v24.22.3-linux-x64"
UNIT="${TEST_ROOT}/etc/systemd/system/pulso-digital.service"
NGINX_AVAILABLE="${TEST_ROOT}/etc/nginx/sites-available/pulsobit.tech.conf"
NGINX_ENABLED="${TEST_ROOT}/etc/nginx/sites-enabled/pulsobit.tech.conf"
HOOK="${TEST_ROOT}/etc/letsencrypt/renewal-hooks/deploy/pulsobit-nginx.sh"

install -d "${RELEASE}/deploy/systemd" "${RELEASE}/deploy/nginx" \
  "${RELEASE}/deploy/letsencrypt/renewal-hooks/deploy" "${RELEASE}/deploy/scripts" \
  "${RELEASE}/site" "${RELEASE}/storage" "${RELEASE}/src" "${RELEASE}/tools" \
  "${NODE_ROOT}/bin" "${NODE_ROOT}/lib/node_modules/npm/bin" \
  "${APP_ROOT}/venv/bin" "${STATE_ROOT}" "${CONFIG_ROOT}" \
  "$(dirname "${UNIT}")" "$(dirname "${NGINX_AVAILABLE}")" \
  "$(dirname "${NGINX_ENABLED}")" "$(dirname "${HOOK}")" "${TEST_ROOT}/bin" "${TEST_ROOT}/calls"
cp "${REPO_ROOT}/deploy/systemd/pulso-digital.service.example" "${RELEASE}/deploy/systemd/"
cp "${REPO_ROOT}/deploy/nginx/pulsobit.tech.conf.example" "${RELEASE}/deploy/nginx/"
cp "${REPO_ROOT}/deploy/letsencrypt/renewal-hooks/deploy/pulsobit-nginx.sh" \
  "${RELEASE}/deploy/letsencrypt/renewal-hooks/deploy/"
cp "${REPO_ROOT}/deploy/scripts/lib.sh" "${REPO_ROOT}/deploy/scripts/94-reconcile-production.sh" \
  "${RELEASE}/deploy/scripts/"
cp "${REPO_ROOT}/package.json" "${RELEASE}/package.json"
cp "${REPO_ROOT}/package-lock.json" "${RELEASE}/package-lock.json"
cp "${REPO_ROOT}/site/environments.json" "${RELEASE}/site/environments.json"
cp "${REPO_ROOT}/storage/config.json" "${RELEASE}/storage/config.json"
chmod 0644 "${RELEASE}/package.json" "${RELEASE}/package-lock.json" "${RELEASE}/storage/config.json" \
  "${RELEASE}/deploy/systemd/pulso-digital.service.example" \
  "${RELEASE}/deploy/nginx/pulsobit.tech.conf.example"
chmod 0755 "${RELEASE}/deploy/scripts/lib.sh" \
  "${RELEASE}/deploy/scripts/94-reconcile-production.sh" \
  "${RELEASE}/deploy/letsencrypt/renewal-hooks/deploy/pulsobit-nginx.sh"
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
raise SystemExit(0)
STUB
chmod 0755 "${NODE_ROOT}/bin/node"
ln -s node "${NODE_ROOT}/bin/npm"
touch "${NODE_ROOT}/lib/node_modules/npm/bin/npm-cli.js"
ln -s /usr/bin/python3 "${APP_ROOT}/venv/bin/python"

printf 'old unit\n' >"${UNIT}"
printf 'old nginx\n' >"${NGINX_AVAILABLE}"
printf 'old hook\n' >"${HOOK}"
ln -s ../sites-available/pulsobit.tech.conf "${NGINX_ENABLED}"

cat >"${CONFIG_ROOT}/pulso.env" <<EOF
PULSO_STORAGE_KEY=fixture-not-a-real-key
PULSO_DATA_ROOT=${STATE_ROOT}
PULSO_PYTHON_BIN=${APP_ROOT}/venv/bin/python
EOF
chmod 0600 "${CONFIG_ROOT}/pulso.env"

cat >"${TEST_ROOT}/bin/systemctl" <<STUB
#!/bin/sh
printf '%s\n' "\$*" >>"${TEST_ROOT}/calls/systemctl"
case "\${1:-}" in
  is-active) exit 1 ;;
  is-enabled) exit 1 ;;
  *) exit 0 ;;
esac
STUB
cat >"${TEST_ROOT}/bin/nginx" <<STUB
#!/bin/sh
printf '%s\n' "\$*" >>"${TEST_ROOT}/calls/nginx"
[ -f "${TEST_ROOT}/fail-nginx" ] && exit 1
exit 0
STUB
cat >"${TEST_ROOT}/bin/systemd-analyze" <<STUB
#!/bin/sh
printf '%s\n' "\$*" >>"${TEST_ROOT}/calls/systemd-analyze"
exit 0
STUB
chmod 0755 "${TEST_ROOT}/bin/systemctl" "${TEST_ROOT}/bin/nginx" "${TEST_ROOT}/bin/systemd-analyze"
export PATH="${TEST_ROOT}/bin:${PATH}"

run_interactive() {
  python3 - "$@" <<'PY'
import errno
import os
import pty
import select
import sys

pid, descriptor = pty.fork()
if pid == 0:
    os.execvpe(sys.argv[1], sys.argv[1:], os.environ)
buffer = b""
answer = b""
status = None
while True:
    try:
        ready, _, _ = select.select([descriptor], [], [], 1)
    except InterruptedError:
        continue
    if ready:
        try:
            chunk = os.read(descriptor, 4096)
        except OSError as error:
            if error.errno == errno.EIO:
                break
            raise
        if not chunk:
            break
        sys.stdout.buffer.write(chunk)
        sys.stdout.buffer.flush()
        buffer += chunk
        if b"Digite RECONCILIAR" in buffer and not answer:
            answer = b"RECONCILIAR\n"
            os.write(descriptor, answer)
    if status is None:
        waited, raw = os.waitpid(pid, os.WNOHANG)
        if waited == pid:
            status = raw
            if not ready:
                break
if status is None:
    _, status = os.waitpid(pid, 0)
raise SystemExit(os.waitstatus_to_exitcode(status))
PY
}

script="${RELEASE}/deploy/scripts/94-reconcile-production.sh"
output=$(/bin/bash "${script}" --dry-run)
printf '%s\n' "${output}" | grep -q 'dry-run concluído'
[[ $(cat "${UNIT}") == "old unit" ]]

run_interactive /bin/bash "${script}" --confirm
cmp -s "${RELEASE}/deploy/systemd/pulso-digital.service.example" "${UNIT}"
cmp -s "${RELEASE}/deploy/nginx/pulsobit.tech.conf.example" "${NGINX_AVAILABLE}"
cmp -s "${RELEASE}/deploy/letsencrypt/renewal-hooks/deploy/pulsobit-nginx.sh" "${HOOK}"
[[ -L ${NGINX_ENABLED} ]]
[[ $(find "${CONFIG_ROOT}/recovery" -mindepth 1 -maxdepth 1 -type d | wc -l) -eq 1 ]]
grep -q 'daemon-reload' "${TEST_ROOT}/calls/systemctl"
grep -q 'reload nginx' "${TEST_ROOT}/calls/systemctl"

ln -s /etc/passwd "${RELEASE}/tools/unsafe-link"
set +e
/bin/bash "${script}" --dry-run >"${TEST_ROOT}/unsafe-link.out" 2>&1
unsafe_status=$?
set -e
[[ ${unsafe_status} -ne 0 ]]
grep -q 'código administrativo' "${TEST_ROOT}/unsafe-link.out"
rm -f -- "${RELEASE}/tools/unsafe-link"

printf '\n# pending validation\n' >>"${RELEASE}/deploy/nginx/pulsobit.tech.conf.example"
previous=$(mktemp "${TEST_ROOT}/previous-nginx.XXXXXX")
cp "${NGINX_AVAILABLE}" "${previous}"
touch "${TEST_ROOT}/fail-nginx"
set +e
run_interactive /bin/bash "${script}" --confirm
failed_status=$?
set -e
[[ ${failed_status} -ne 0 ]]
cmp -s "${previous}" "${NGINX_AVAILABLE}"
[[ -L ${NGINX_ENABLED} ]]
rm -f "${TEST_ROOT}/fail-nginx" "${previous}"

printf 'RECONCILIATION_SIMULATION_OK\n'
