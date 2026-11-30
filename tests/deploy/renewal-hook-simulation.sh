#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
TEST_ROOT=$(mktemp -d /tmp/pulso-deploy-test.renewal.XXXXXX)
cleanup() {
  [[ ${TEST_ROOT} == /tmp/pulso-deploy-test.* ]] || exit 1
  rm -rf -- "${TEST_ROOT}"
}
trap cleanup EXIT

install -d "${TEST_ROOT}/bin"
cat >"${TEST_ROOT}/bin/nginx" <<'STUB'
#!/bin/sh
exit 0
STUB
cat >"${TEST_ROOT}/bin/systemctl" <<STUB
#!/bin/sh
[ "\${1:-}" = "reload" ] && [ "\${2:-}" = "nginx" ] || exit 2
[ ! -f "${TEST_ROOT}/reload-fail" ]
STUB
cat >"${TEST_ROOT}/bin/logger" <<STUB
#!/bin/sh
shift 2
printf '%s\n' "\$*" >>"${TEST_ROOT}/journal.log"
STUB
chmod 0755 "${TEST_ROOT}/bin/nginx" "${TEST_ROOT}/bin/systemctl" "${TEST_ROOT}/bin/logger"
export PATH="${TEST_ROOT}/bin:${PATH}"

hook="${REPO_ROOT}/deploy/letsencrypt/renewal-hooks/deploy/pulsobit-nginx.sh"
RENEWED_LINEAGE=/etc/letsencrypt/live/pulsobit.tech /bin/sh "${hook}"
grep -q 'nginx reload completed' "${TEST_ROOT}/journal.log"

touch "${TEST_ROOT}/reload-fail"
set +e
RENEWED_LINEAGE=/etc/letsencrypt/live/pulsobit.tech /bin/sh "${hook}"
status=$?
set -e
[[ ${status} -ne 0 ]]
grep -q 'nginx reload failed' "${TEST_ROOT}/journal.log"

: >"${TEST_ROOT}/journal.log"
RENEWED_LINEAGE=/etc/letsencrypt/live/other /bin/sh "${hook}"
[[ ! -s "${TEST_ROOT}/journal.log" ]]
printf 'RENEWAL_HOOK_SIMULATION_OK\n'
