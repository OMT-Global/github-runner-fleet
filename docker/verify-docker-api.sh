#!/usr/bin/env bash
set -euo pipefail

fail() {
  printf 'Docker compatibility preflight failed: %s\n' "$*" >&2
  exit 1
}

api_at_least() {
  [[ "$(printf '%s\n%s\n' "$1" "$2" | sort -V | sed -n '1p')" == "$2" ]]
}

minimum_server_api="${DOCKER_MIN_SERVER_API_VERSION:-1.44}"
api_pattern='^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'
if ! [[ "$minimum_server_api" =~ $api_pattern ]] || ! api_at_least "$minimum_server_api" 1.44; then
  fail "DOCKER_MIN_SERVER_API_VERSION must be a major.minor version of at least 1.44"
fi

# The client reports its negotiated API. A permissive daemon can still accept
# a client that is too old for the fleet's Docker build contract.
format='client_version={{.Client.Version}} client_api={{.Client.APIVersion}} server_version={{.Server.Version}} server_api={{.Server.APIVersion}} server_min_api={{.Server.MinAPIVersion}}'
report="$(docker version --format "$format")" ||
  fail "the runner execution account cannot negotiate with the configured daemon"
printf 'Docker compatibility preflight: %s\n' "$report"
report_pattern='^client_version=[^[:space:]]+ client_api=([^[:space:]]+) server_version=[^[:space:]]+ server_api=([^[:space:]]+) server_min_api=([^[:space:]]+)$'
[[ "$report" =~ $report_pattern ]] || fail "missing or malformed docker version fields"
client_api="${BASH_REMATCH[1]}"
server_api="${BASH_REMATCH[2]}"
server_min_api="${BASH_REMATCH[3]}"

[[ "$client_api" =~ $api_pattern ]] || fail "invalid client API version"
[[ "$server_api" =~ $api_pattern ]] || fail "invalid server API version"
[[ "$server_min_api" =~ $api_pattern ]] || fail "invalid server minimum API version"
api_at_least "$client_api" 1.44 || fail "client API $client_api is older than required 1.44"
api_at_least "$server_api" "$minimum_server_api" ||
  fail "server API $server_api is older than required $minimum_server_api"
if ! api_at_least "$client_api" "$server_min_api" || ! api_at_least "$server_api" "$client_api"; then
  fail "negotiated client API $client_api is outside the daemon range $server_min_api to $server_api"
fi
