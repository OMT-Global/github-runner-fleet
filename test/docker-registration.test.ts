import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

// Exercise the entrypoint's actual guard and startup order. Stub host setup
// and job execution; stop at the token boundary, never start a real runner.
const entry = readFileSync("docker/runner-entrypoint.sh", "utf8");
const guard = entry.match(/^verify_docker_api_compatibility\(\) \{\n[\s\S]*?^\}$/m)?.[0];
const startup = entry.match(/^prepare_state_dir\n[\s\S]*?(?=^if ! registration_token=)/m)?.[0];
if (!guard || !startup) throw new Error("review the entrypoint test boundaries");

const harness = [
  "set -Eeuo pipefail",
  guard,
  `
  log() { :; }
  prepare_state_dir() { runner_exec_mode="$MODE"; }
  prepare_runtime_dirs() { :; }
  prepare_runner_home() { echo home; }
  prepare_audit_log() { :; }
  install_runner_hooks() { :; }
  docker() {
    [[ "$1 $2" == "version --format" ]] || return 2
    echo "client_version=29 client_api=$API server_version=29 server_api=1.54 server_min_api=1.44"
    return "$DOCKER_STATUS"
  }
  run_runner_job_bash() {
    echo "check:$runner_exec_mode"
    [[ "$1" == /usr/local/bin/verify-docker-api.sh ]] || return 3
    ( source docker/verify-docker-api.sh )
  }`,
  startup,
  "echo registration-boundary"
].join("\n");

for (const [plane, labels, mode, check] of [
  ["linux-docker", "linux", "root", true],
  ["shell", "docker-capable,linux", "runner", true],
  ["shell", "linux,docker-capable,x64", "runner", true],
  ["shell", "linux,docker-capable", "root", true],
  ["shell", "linux,not-docker-capable", "runner", false],
  ["shell", "linux", "root", false],
] as const) {
  test.each([
    ["1.54", "0", ""],
    ["1.41", "0", "older than required"],
    ["1.54", "1", "cannot negotiate"],
  ])(`${plane} ${labels} ${mode}: API %s exit %s`, (api, status, reason) => {
    const result = spawnSync("bash", ["-c", harness], {
      encoding: "utf8",
      env: {
        PATH: "/usr/bin:/bin", RUNNER_NAME: "fixture", FLEET_PLANE: plane, RUNNER_LABELS: labels,
        MODE: mode, API: api, DOCKER_STATUS: status
      }
    });
    const blocked = check && !!reason;
    expect(result.status, result.stderr).toBe(blocked ? 1 : 0);
    if (blocked) expect(result.stderr).toContain(reason);
    const trace = result.stdout.trim().split("\n")
      .filter(line => !line.startsWith("Docker compatibility preflight: "));
    expect(trace).toEqual([
      ...(check ? [`check:${mode}`] : []),
      ...(blocked ? [] : ["home", "registration-boundary"])
    ]);
  });
}
