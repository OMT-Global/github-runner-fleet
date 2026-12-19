import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";

const tempRoots: string[] = [];
const runnerCredentialNames = [
  "GITHUB_PAT",
  "GITHUB_TOKEN",
  "GH_TOKEN",
  "GITHUB_APP_ID",
  "GITHUB_APP_INSTALLATION_ID",
  "GITHUB_APP_PRIVATE_KEY",
];

afterEach(() => {
  for (const tempRoot of tempRoots.splice(0)) {
    fs.rmSync(tempRoot, { force: true, recursive: true });
  }
});

function makeTempRoot() {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "runner-smoke-"));
  tempRoots.push(tempRoot);
  return tempRoot;
}

function withoutRunnerCredentials(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const scrubbedEnv = { ...env };
  for (const name of runnerCredentialNames) {
    delete scrubbedEnv[name];
  }
  return scrubbedEnv;
}

// Resolve as soon as the mock API prints its readiness sentinel on
// stdout. This is event-driven (no fixed-interval polling), and rejects
// immediately if the child fails to spawn or exits early, so the only
// way to hit `timeoutMs` is a genuine startup hang.
function waitForReady(
  server: ChildProcess,
  host: string,
  port: number,
  timeoutMs = 15000
): Promise<void> {
  return new Promise((resolve, reject) => {
    let buffer = "";
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      server.stdout?.off("data", onData);
      server.off("error", onError);
      server.off("exit", onExit);
    };
    const settle = (fn: () => void) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn();
    };

    const onData = (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      if (buffer.includes(`ready ${host}:${port}`)) {
        settle(resolve);
      }
    };
    const onError = (error: Error) => {
      settle(() => reject(error));
    };
    const onExit = (code: number | null) => {
      settle(() =>
        reject(new Error(`mock API exited before becoming ready (code ${code})`))
      );
    };

    const timer = setTimeout(() => {
      settle(() =>
        reject(new Error(`mock API did not become ready within ${timeoutMs}ms`))
      );
    }, timeoutMs);

    server.stdout?.on("data", onData);
    server.once("error", onError);
    server.once("exit", onExit);
  });
}

describe("runner registration smoke harness", () => {
  test("serves deterministic registration and cleanup tokens", async () => {
    const tempRoot = makeTempRoot();
    const logPath = path.join(tempRoot, "mock-api.log");
    const port = 18080 + Number(process.env.VITEST_POOL_ID ?? "0");
    const host = "127.0.0.1";
    const server = spawn("node", ["scripts/smoke/mock-api.mjs"], {
      env: {
        ...process.env,
        MOCK_HOST: host,
        MOCK_LOG_PATH: logPath,
        MOCK_PORT: String(port),
      },
      stdio: ["ignore", "pipe", "ignore"],
    });

    try {
      await waitForReady(server, host, port);

      await expect(
        fetch(
          `http://127.0.0.1:${port}/orgs/test-org/actions/runners/registration-token`,
          { method: "POST" }
        ).then((response) => response.json())
      ).resolves.toEqual({ token: "registration-token" });

      await expect(
        fetch(
          `http://127.0.0.1:${port}/orgs/test-org/actions/runners/remove-token`,
          { method: "POST" }
        ).then((response) => response.json())
      ).resolves.toEqual({ token: "remove-token" });

      const log = fs.readFileSync(logPath, "utf8");
      expect(log).toContain(
        "POST /orgs/test-org/actions/runners/registration-token"
      );
      expect(log).toContain("POST /orgs/test-org/actions/runners/remove-token");
    } finally {
      server.kill();
    }
  });

  test("records runner config and execution state without a live runner bundle", () => {
    const tempRoot = makeTempRoot();
    const runnerHome = path.join(tempRoot, "runner-home");
    const workDir = path.join(tempRoot, "_work");
    fs.mkdirSync(runnerHome, { recursive: true });
    fs.mkdirSync(workDir, { recursive: true });
    const resolvedRunnerHome = fs.realpathSync(runnerHome);

    const env = {
      ...withoutRunnerCredentials(process.env),
      RUNNER_EXECUTION_MODE: "runner",
      RUNNER_STATE_DIR: tempRoot,
      RUNNER_WORK_DIR: workDir,
    };

    const configResult = spawnSync(
      "bash",
      [
        path.resolve("scripts/smoke/actions-runner/config.sh"),
        "--unattended",
        "--token",
        "registration-token",
        "--runnergroup",
        "synology-private",
        "--ephemeral",
        "--disableupdate",
      ],
      { cwd: runnerHome, encoding: "utf8", env }
    );
    expect(configResult.status).toBe(0);

    const runResult = spawnSync(
      "bash",
      [path.resolve("scripts/smoke/actions-runner/run.sh")],
      { cwd: runnerHome, encoding: "utf8", env }
    );
    expect(runResult.status).toBe(0);
    expect(runResult.stdout.trim()).toBe("job output");

    const removeResult = spawnSync(
      "bash",
      [
        path.resolve("scripts/smoke/actions-runner/config.sh"),
        "remove",
        "--token",
        "remove-token",
      ],
      { cwd: runnerHome, encoding: "utf8", env }
    );
    expect(removeResult.status).toBe(0);

    expect(fs.readFileSync(path.join(tempRoot, "config-invocations.log"), "utf8"))
      .toContain("--token registration-token");
    expect(fs.readFileSync(path.join(tempRoot, "config-invocations.log"), "utf8"))
      .toContain("remove --token remove-token");
    expect(fs.readFileSync(path.join(tempRoot, "config-context.log"), "utf8"))
      .toContain("config path: " + resolvedRunnerHome);
    expect(fs.readFileSync(path.join(tempRoot, "run-context.log"), "utf8"))
      .toContain("run path: " + resolvedRunnerHome);
    expect(fs.readFileSync(path.join(tempRoot, "run-context.log"), "utf8"))
      .toContain("run mode: runner");
    expect(fs.existsSync(path.join(runnerHome, ".runner"))).toBe(true);
    expect(fs.existsSync(path.join(workDir, "workspace", "job.txt"))).toBe(true);
  });

  test("scrubs GitHub credentials before launching runner jobs", () => {
    const linuxEntrypoint = fs.readFileSync(
      path.resolve("docker/runner-entrypoint.sh"),
      "utf8"
    );
    const windowsEntrypoint = fs.readFileSync(
      path.resolve("docker/runner-entrypoint.ps1"),
      "utf8"
    );
    const macosBootstrap = fs.readFileSync(
      path.resolve("scripts/guest/macos-runner-bootstrap.sh"),
      "utf8"
    );

    for (const name of runnerCredentialNames) {
      expect(linuxEntrypoint).toContain(`-u ${name}`);
      expect(windowsEntrypoint).toContain(`\"${name}\"`);
    }
    expect(linuxEntrypoint).toContain("scrub_github_auth_env");
    expect(linuxEntrypoint).toContain("run_runner_job_bash");
    expect(windowsEntrypoint).toContain("Out-Null");
    expect(windowsEntrypoint).toContain("$runnerExitCode = Invoke-ActionsRunner");
    expect(windowsEntrypoint).toContain("exit $runnerExitCode");
    expect(windowsEntrypoint).not.toContain("exit (Invoke-ActionsRunner)");
    expect(macosBootstrap).toContain(
      "unset GITHUB_PAT GITHUB_TOKEN GH_TOKEN GITHUB_APP_ID GITHUB_APP_INSTALLATION_ID GITHUB_APP_PRIVATE_KEY"
    );
  });

  test("wires the smoke script to run both execution modes and verify cleanup", () => {
    const script = fs.readFileSync(
      path.resolve("scripts/smoke-test.sh"),
      "utf8"
    );

    expect(script).toContain("run_smoke_case runner");
    expect(script).toContain("run_smoke_case root");
    expect(script).toContain("grep -q -- \"remove --token remove-token\"");
    expect(script).toContain(
      "grep -q \"runner registration removed cleanly\""
    );
    expect(script).toContain("verify_python_toolcache");
    expect(script).toContain("verify_docker_cli");
  });
});


describe("smoke Docker API floor forwarding", () => {
  test.each([undefined, "", "1.55", "latest", "1.40", " 1.55 ", "1.55 extra"])(
    "passes floor %j as one explicit environment argument before the image",
    (floor) => {
      const script = fs.readFileSync(path.resolve("scripts/smoke-test.sh"), "utf8");
      const functionSource = script.match(/^verify_docker_cli\(\) \{\n[\s\S]*?^\}/m)?.[0];
      expect(functionSource).toBeDefined();
      const result = spawnSync("bash", ["--noprofile", "--norc", "-c", `
set -euo pipefail
log() { :; }
docker_cmd() { printf '%s\\0' "$@"; }
IMAGE_REF=fixture-smoke-image:local
${functionSource}
verify_docker_cli
`], {
        cwd: makeTempRoot(),
        encoding: "utf8",
        timeout: 5000,
        env: {
          PATH: "/usr/bin:/bin",
          ...(floor === undefined ? {} : { DOCKER_MIN_SERVER_API_VERSION: floor }),
        },
      });
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout.endsWith("\0")).toBe(true);
      const args = result.stdout.split("\0").slice(0, -1);
      const envIndex = args.indexOf("--env");
      const imageIndex = args.indexOf("fixture-smoke-image:local");
      expect(args.slice(0, 2)).toEqual(["run", "--rm"]);
      expect(args.filter((arg) => arg === "--env")).toHaveLength(1);
      expect(envIndex).toBeGreaterThan(-1);
      expect(imageIndex).toBeGreaterThan(envIndex + 1);
      expect(args[envIndex + 1]).toBe(`DOCKER_MIN_SERVER_API_VERSION=${floor || "1.44"}`);
      expect(args.filter((arg) => arg.startsWith("DOCKER_MIN_SERVER_API_VERSION=")))
        .toEqual([`DOCKER_MIN_SERVER_API_VERSION=${floor || "1.44"}`]);
      expect(args[imageIndex + 1]).toBe("-lc");
    }
  );
});
