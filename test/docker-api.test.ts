import { spawnSync } from "node:child_process";
import { describe, expect, test } from "vitest";

function report(client: string, server: string, minimum = "1.24"): string {
  return `client_version=29.10.0 client_api=${client} server_version=29.4.2 server_api=${server} server_min_api=${minimum}`;
}

function check(output: string, floor = "", exitCode = 0) {
  // Exercise the shipped check without a Docker socket or inherited credentials.
  return spawnSync("bash", ["-c", `
    docker() {
      [[ "$1 $2" == "version --format" ]] || return 2
      for field in Client.Version Client.APIVersion Server.Version Server.APIVersion Server.MinAPIVersion; do
        [[ "$3" == *"{{.$field}}"* ]] || return 2
      done
      printf '%s\\n' "$REPORT"
      return "$EXIT_CODE"
    }
    source docker/verify-docker-api.sh
  `], {
    encoding: "utf8",
    env: {
      PATH: "/usr/bin:/bin",
      REPORT: output,
      EXIT_CODE: String(exitCode),
      DOCKER_MIN_SERVER_API_VERSION: floor
    }
  });
}

describe("Docker compatibility preflight", () => {
  test.each([
    report("1.44", "1.44", "1.44"),
    report("1.44", "1.54"),
    report("1.54", "1.100")
  ])("reports compatible versions for %s", (output) => {
    const result = check(output);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(output);
  });

  test.each([
    [report("1.41", "1.54"), "client API 1.41 is older than required 1.44"],
    [report("1.44", "1.9"), "server API 1.9 is older than required 1.44"],
    [report("1.44", "1.54", "1.45"), "outside the daemon range"],
    [report("1.55", "1.54"), "outside the daemon range"],
    [report("v1.44", "1.54"), "invalid client API"],
    [report("1.44", "1.54.1"), "invalid server API"],
    [report("1.44", "1.54", "unknown"), "invalid server minimum API"],
    [report("", "1.54"), "missing or malformed"],
    [report("1.44", ""), "missing or malformed"],
    ["", "missing or malformed"]
  ])("rejects %s", (output, reason) => {
    const result = check(output);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(reason);
  });

  test("rejects a failed negotiation even if Docker printed valid fields", () => {
    const result = check(report("1.54", "1.54"), "", 1);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("cannot negotiate");
  });

  test("allows operators to raise the server floor only", () => {
    const output = report("1.44", "1.54");
    expect(check(output, "1.54").status).toBe(0);
    expect(check(output, "1.55").stderr).toContain("server API 1.54 is older than required 1.55");
    expect(check(output, "1.40").stderr).toContain("DOCKER_MIN_SERVER_API_VERSION");
    expect(check(output, "latest").stderr).toContain("DOCKER_MIN_SERVER_API_VERSION");
  });
});
