#!/bin/sh
set -eu

[ "${RENEWED_LINEAGE:-}" = "/etc/letsencrypt/live/pulsobit.tech" ] || exit 0

if output=$(nginx -t 2>&1); then
  logger -t pulsobit-certbot "certificate renewed; nginx configuration valid"
else
  printf '%s\n' "${output}" >&2
  logger -t pulsobit-certbot "certificate renewed but nginx -t failed"
  exit 1
fi

if ! systemctl reload nginx; then
  logger -t pulsobit-certbot "nginx reload failed after certificate renewal"
  exit 1
fi
logger -t pulsobit-certbot "nginx reload completed after certificate renewal"
