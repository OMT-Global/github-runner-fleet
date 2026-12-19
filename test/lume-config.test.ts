import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { loadLumeConfig, lumeRunnerGroupExpectations, renderLumeShellExports } from "../src/lib/lume-config.js";
import type { DeploymentEnv } from "../src/lib/env.js";

const tempPaths: string[] = [];

afterEach(() => {
  for (const tempPath of tempPaths.splice(0)) {
    fs.rmSync(tempPath, { recursive: true, force: true });
  }
});

describe("loadLumeConfig", () => {
  test("slot group override survives repeated renders without affecting its companion", () => {
    const directory = createTempDir();
    const file = path.join(directory, "lume.yaml");
    const source = `version: 1
pool:
  key: macos-private
  runnerGroup: macos-private
  slotRunnerGroups:
    "2": macos-isolated
  size: 2
  telemetry:
    enabled: true
    endpoint: https://otel.example.com:4318
  vmBaseName: macos-runner-base
  vmSlotPrefix: macos-runner-slot
`;
    fs.writeFileSync(file, source);
    for (let turn = 0; turn < 2; turn++) {
      const config = loadLumeConfig(file, deploymentEnv());
      expect(renderLumeShellExports(config, 1)).toContain("export RUNNER_GROUP='macos-private'");
      expect(renderLumeShellExports(config, 2)).toContain("export RUNNER_GROUP='macos-isolated'");
      expect(renderLumeShellExports(config, 2)).toContain("runner.group=macos-isolated,");
      expect(lumeRunnerGroupExpectations(config).map((entry) => entry.runnerGroup))
        .toEqual(["macos-private", "macos-isolated"]);
      expect(config.slots).toHaveLength(2);
    }
    fs.writeFileSync(file, source.replace('"2":', '"3":'));
    expect(() => loadLumeConfig(file, deploymentEnv())).toThrow(/exceeds pool size/);
    fs.writeFileSync(file, source.replace('"2":', '"0":'));
    expect(() => loadLumeConfig(file, deploymentEnv())).toThrow();
  });

  test.each(["public", "PuBLic"])("rejects the %s label on a private Lume pool", (label) => {
    const file = path.join(createTempDir(), "lume.yaml");
    fs.writeFileSync(file, `version: 1
pool:
  key: macos-private
  labels: [xcode, ${label}]
  size: 1
  vmBaseName: macos-runner-base
  vmSlotPrefix: macos-runner-slot
`);
    expect(() => loadLumeConfig(file, deploymentEnv())).toThrow(/public label/);
  });

  test("injects default macOS runner labels and derives slot manifests", () => {
    const directory = createTempDir();
    const configPath = path.join(directory, "lume-runners.yaml");

    fs.writeFileSync(
      configPath,
      `version: 1
pool:
  key: macos-private
  organization: example
  runnerGroup: macos-private
  labels:
    - custom
  size: 2
  vmBaseName: macos-runner-base
  vmSlotPrefix: macos-runner-slot
`,
      "utf8"
    );

    const config = loadLumeConfig(configPath, deploymentEnv());

    expect(config.pool.labels).toEqual([
      "self-hosted",
      "macOS",
      "ARM64",
      "private",
      "custom"
    ]);
    expect(config.slots).toHaveLength(2);
    expect(config.slots[0]).toMatchObject({
      index: 1,
      slotKey: "slot-01",
      vmName: "macos-runner-slot-01",
      runnerName: "macos-runner-slot-01"
    });
    expect(config.host.envFile).toBe(
      "/Users/tester/Library/Application Support/github-runner-fleet/lume/runner.env"
    );
    expect(config.host.ipswPath).toBe(
      "/Users/tester/Library/Application Support/github-runner-fleet/lume/cache/latest.ipsw"
    );
    expect(config.host.reconcileStateFile).toBe(
      "/Users/tester/Library/Application Support/github-runner-fleet/lume/reconcile-state.json"
    );
  });

  test("prefers a runner version pinned in lume config over the env default", () => {
    const directory = createTempDir();
    const configPath = path.join(directory, "lume-runners.yaml");

    fs.writeFileSync(
      configPath,
      `version: 1
pool:
  key: macos-private
  size: 1
  vmBaseName: macos-runner-base
  vmSlotPrefix: macos-runner-slot
  runnerVersion: 2.340.0
`,
      "utf8"
    );

    const config = loadLumeConfig(configPath, deploymentEnv());
    const shellExports = renderLumeShellExports(config, 1);

    expect(config.pool.runnerVersion).toBe("2.340.0");
    expect(shellExports).toContain("export RUNNER_VERSION='2.340.0'");
  });

  test("renders shell exports for a specific slot", () => {
    const directory = createTempDir();
    const configPath = path.join(directory, "lume-runners.yaml");

    fs.writeFileSync(
      configPath,
      `version: 1
pool:
  key: macos-private
  size: 1
  vmBaseName: macos-runner-base
  vmSlotPrefix: macos-runner-slot
`,
      "utf8"
    );

    const config = loadLumeConfig(configPath, deploymentEnv());
    const shellExports = renderLumeShellExports(config, 1);

    expect(shellExports).toContain("export LUME_VM_NAME='macos-runner-slot-01'");
    expect(shellExports).toContain("export RUNNER_NAME='macos-runner-slot-01'");
    expect(shellExports).toContain(
      "export LUME_HOST_IPSW_PATH='/Users/tester/Library/Application Support/github-runner-fleet/lume/cache/latest.ipsw'"
    );
    expect(shellExports).toContain(
      "export LUME_RECONCILE_STATE_FILE='/Users/tester/Library/Application Support/github-runner-fleet/lume/reconcile-state.json'"
    );
    expect(shellExports).toContain(
      "export RUNNER_LABELS='self-hosted,macOS,ARM64,private'"
    );
  });

  test("requires the guest password from config or LUME_GUEST_PASSWORD", () => {
    const directory = createTempDir();
    const configPath = path.join(directory, "lume-runners.yaml");

    fs.writeFileSync(
      configPath,
      `version: 1
pool:
  key: macos-private
  size: 1
  vmBaseName: macos-runner-base
  vmSlotPrefix: macos-runner-slot
`,
      "utf8"
    );

    expect(() =>
      loadLumeConfig(configPath, deploymentEnv({ LUME_GUEST_PASSWORD: "" }))
    ).toThrow(/LUME_GUEST_PASSWORD/);
  });

  test("advertises Sparkle release capability from the checked-in Lume pool", () => {
    const config = loadLumeConfig(
      path.resolve("config/lume-runners.yaml"),
      deploymentEnv()
    );

    expect(config.pool.imageTag).toBe("sequoia-xcode-16-sparkle-2.9.4");
    expect(config.pool.labels).toContain("sparkle-release");
    expect(config.slots[0].runnerLabels).toContain("sparkle-release");
  });

  test("renders OTEL shell exports when telemetry is enabled", () => {
    const directory = createTempDir();
    const configPath = path.join(directory, "lume-runners.yaml");

    fs.writeFileSync(
      configPath,
      `version: 1
pool:
  key: macos-private
  size: 1
  vmBaseName: macos-runner-base
  vmSlotPrefix: macos-runner-slot
  telemetry:
    enabled: true
    endpoint: https://otel.example.com:4318
    protocol: http/protobuf
    resourceAttributes:
      service.namespace: runner-fleet
`,
      "utf8"
    );

    const config = loadLumeConfig(configPath, deploymentEnv());
    const shellExports = renderLumeShellExports(config, 1);

    expect(shellExports).toContain(
      "export OTEL_EXPORTER_OTLP_ENDPOINT='https://otel.example.com:4318'"
    );
    expect(shellExports).toContain(
      "export OTEL_EXPORTER_OTLP_PROTOCOL='http/protobuf'"
    );
    expect(shellExports).toContain(
      "export OTEL_RESOURCE_ATTRIBUTES='github.organization=omt-global,runner.group=macos-private,runner.name=macos-runner-slot-01,runner.pool=macos-private,runner.plane=lume,runner.slot=slot-01,service.namespace=runner-fleet'"
    );
  });
});

function deploymentEnv(raw: Record<string, string> = {}): DeploymentEnv {
  return {
    githubApiUrl: "https://api.github.com",
    githubPat: undefined,
    synologyRunnerBaseDir: "/volume1/docker/github-runner-fleet",
    synologyHost: "nas.example.com",
    synologyPort: "5001",
    synologyUsername: "admin",
    synologyPassword: "secret",
    synologySecure: true,
    synologyCertVerify: false,
    synologyDsmVersion: 7,
    synologyApiRepo: "/Users/tester/src/synology-api",
    synologyProjectDir: "/volume1/docker/github-runner-fleet",
    synologyProjectComposeFile: "compose.yaml",
    synologyProjectEnvFile: ".env",
    synologyInstallPullImages: true,
    synologyInstallForceRecreate: true,
    synologyInstallRemoveOrphans: true,
    linuxDockerRunnerBaseDir: "/srv/github-runner-fleet/linux-docker",
    linuxDockerHost: "docker-host.example.com",
    linuxDockerPort: "22",
    linuxDockerUsername: "runner",
    linuxDockerProjectDir: "/srv/github-runner-fleet/linux-docker",
    linuxDockerProjectComposeFile: "compose.yaml",
    linuxDockerProjectEnvFile: ".env",
    linuxDockerInstallPullImages: true,
    linuxDockerInstallForceRecreate: true,
    linuxDockerInstallRemoveOrphans: true,
    lumeRunnerBaseDir:
      "/Users/tester/Library/Application Support/github-runner-fleet/lume",
    lumeRunnerEnvFile:
      "/Users/tester/Library/Application Support/github-runner-fleet/lume/runner.env",
    lumeRunnerIpswPath:
      "/Users/tester/Library/Application Support/github-runner-fleet/lume/cache/latest.ipsw",
    composeProjectName: "github-runner-fleet",
    runnerVersion: "2.333.0",
    raw: {
      GITHUB_API_URL: "https://api.github.com",
      SYNOLOGY_RUNNER_BASE_DIR: "/volume1/docker/github-runner-fleet",
      LINUX_DOCKER_RUNNER_BASE_DIR: "/srv/github-runner-fleet/linux-docker",
      LUME_RUNNER_BASE_DIR:
        "/Users/tester/Library/Application Support/github-runner-fleet/lume",
      LUME_RUNNER_ENV_FILE:
        "/Users/tester/Library/Application Support/github-runner-fleet/lume/runner.env",
      LUME_RUNNER_IPSW_PATH:
        "/Users/tester/Library/Application Support/github-runner-fleet/lume/cache/latest.ipsw",
      LUME_GUEST_PASSWORD: "secret",
      COMPOSE_PROJECT_NAME: "github-runner-fleet",
      RUNNER_VERSION: "2.333.0",
      ...raw
    }
  };
}

function createTempDir(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lume-config-"));
  tempPaths.push(directory);
  return directory;
}


import { readCanonicalRunnerVersion } from "../src/lib/runner-version.js";

test("checked-in Lume slots inherit and export canonical and alternate runner versions", () => {
  const canonical = readCanonicalRunnerVersion();
  const alternate = canonical === "0.0.0" ? "0.0.1" : "0.0.0";
  for (const version of [canonical, alternate]) {
    const env = {
      ...deploymentEnv({ RUNNER_VERSION: version }),
      runnerVersion: version
    };
    const config = loadLumeConfig(path.resolve("config/lume-runners.yaml"), env);
    expect(config.pool.runnerVersion).toBe(version);
    expect(config.slots).toHaveLength(config.pool.size);
    expect(config.slots.length).toBeGreaterThan(0);
    for (const slot of config.slots) {
      const versionExports = renderLumeShellExports(config, slot.index)
        .split("\n")
        .filter((line) => line.startsWith("export RUNNER_VERSION="));
      expect(versionExports, `slot ${slot.index}, version ${version}`).toEqual([
        `export RUNNER_VERSION='${version}'`
      ]);
    }
  }
});
