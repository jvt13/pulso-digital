#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
TEST_ROOT=$(mktemp -d /tmp/pulso-deploy-test.systemd.XXXXXX)
cleanup() {
  [[ ${TEST_ROOT} == /tmp/pulso-deploy-test.* ]] || exit 1
  rm -rf -- "${TEST_ROOT}"
}
trap cleanup EXIT

command -v systemd-analyze >/dev/null 2>&1 || {
  printf 'SYSTEMD_SIMULATION_SKIPPED\n'
  exit 0
}

install -d -m 0755 \
  "${TEST_ROOT}/etc/systemd/system" \
  "${TEST_ROOT}/etc/pulso-digital" \
  "${TEST_ROOT}/opt/pulso-digital/runtime/node-v24.22.3-linux-x64/bin" \
  "${TEST_ROOT}/opt/pulso-digital/current/src/automation" \
  "${TEST_ROOT}/opt/pulso-digital/current/content" \
  "${TEST_ROOT}/opt/pulso-digital/current/public" \
  "${TEST_ROOT}/opt/pulso-digital/venv/bin" \
  "${TEST_ROOT}/var/lib/pulso-digital" \
  "${TEST_ROOT}/var/www/pulso-digital"
install -m 0644 "${REPO_ROOT}/deploy/systemd/pulso-digital.service.example" \
  "${TEST_ROOT}/etc/systemd/system/pulso-digital.service"
for target in sysinit basic network-online multi-user; do
  printf '[Unit]\nDescription=Verification %s target\n' "${target}" \
    >"${TEST_ROOT}/etc/systemd/system/${target}.target"
done
install -m 0755 /bin/true "${TEST_ROOT}/opt/pulso-digital/runtime/node-v24.22.3-linux-x64/bin/node"
touch "${TEST_ROOT}/opt/pulso-digital/current/src/automation/cli.mjs" \
  "${TEST_ROOT}/etc/pulso-digital/pulso.env" \
  "${TEST_ROOT}/opt/pulso-digital/venv/bin/python"

systemd-analyze verify --root="${TEST_ROOT}" /etc/systemd/system/pulso-digital.service
printf 'SYSTEMD_SIMULATION_OK\n'
