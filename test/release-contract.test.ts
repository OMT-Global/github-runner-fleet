import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { describe, expect, test } from "vitest";
import { renderCompose } from "../src/lib/compose.js";
import { loadConfig } from "../src/lib/config.js";
import { renderLinuxDockerCompose } from "../src/lib/linux-docker-compose.js";
import { loadLinuxDockerConfig } from "../src/lib/linux-docker-config.js";
import { buildLinuxDockerInstallPlan } from "../src/lib/linux-docker-install.js";
import { buildSynologyInstallPlan } from "../src/lib/synology-install.js";
import { deploymentEnvFixture } from "./fixtures/rendered-artifacts.js";

describe("release contract", () => {
  test.each(["pools.yaml", "linux-docker-runners.yaml"])(
    "ships only private self-hosted pools in %s",
    (file) => {
      const config = YAML.parse(fs.readFileSync(path.resolve("config", file), "utf8")) as {
        pools: Array<{ visibility: string; allowedRepositories?: string[] }>;
      };
      expect(config.pools.length).toBeGreaterThan(0);
      expect(config.pools.every((pool) => pool.visibility === "private")).toBe(true);
      const allowed = config.pools.flatMap((pool) => pool.allowedRepositories ?? []);
      expect(allowed.map((repo) => repo.toLowerCase())).not.toContain("omt-global/github-runner-fleet");
    }
  );

  test("renders the release image for every configured Linux runner slot", () => {
    const { version } = JSON.parse(fs.readFileSync("package.json", "utf8"));
    const repository = "ghcr.io/omt-global/github-runner-fleet";
    const env = deploymentEnvFixture();
    const synology = loadConfig("config/pools.yaml", env);
    const linux = loadLinuxDockerConfig("config/linux-docker-runners.yaml", env);
    const plans = [
      {
        config: synology,
        plan: buildSynologyInstallPlan(synology, env, renderCompose(synology, env))
      },
      {
        config: linux,
        plan: buildLinuxDockerInstallPlan(linux, env, renderLinuxDockerCompose(linux, env))
      }
    ];

    for (const { config, plan } of plans) {
      expect(config.image).toEqual({ repository, tag: version });
      const { services } = YAML.parse(plan.composeContent) as {
        services: Record<string, { image: string; environment: { FLEET_POOL_KEY: string } }>;
      };
      const slots = Object.values(services);
      expect(slots.length).toBeGreaterThan(0);
      for (const service of slots) {
        expect(service.image).toBe(`${repository}:${version}`);
      }
      const expectedPools = config.pools.flatMap(({ key, size }) => Array(size).fill(key));
      expect(slots.map(({ environment }) => environment.FLEET_POOL_KEY).sort())
        .toEqual(expectedPools.sort());
    }
  });

  test("keeps implicit Compose files out of the repository root", () => {
    const defaults = fs.readdirSync(".").filter((name) =>
      /^(docker-)?compose(\.override)?\.ya?ml$/i.test(name)
    );
    expect(defaults).toEqual([]);
  });

  test("documents verification-only recovery without replacing an existing tag", () => {
    const recovery = fs.readFileSync(
      path.resolve("docs/release-recovery.md"),
      "utf8"
    );

    expect(recovery).toContain("verification-only recovery mode");
    expect(recovery).toContain("does not rebuild, replace, re-sign, or re-attest");
    expect(recovery).toContain("supersede the candidate with a new version");
    expect(recovery).toContain("bounded to five minutes");
    expect(recovery).toContain("Version `0.2.3` supersedes these candidates");
  });

  test("keeps the unreleased Windows plane explicitly experimental", () => {
    const readme = fs.readFileSync(path.resolve("README.md"), "utf8");
    const windowsConfig = fs.readFileSync(
      path.resolve("config/windows-runners.yaml"),
      "utf8"
    );

    expect(readme).toContain("Windows Docker Template (Experimental)");
    expect(readme).toContain(
      "does not currently build, publish, sign, or smoke-test a Windows image"
    );
    expect(windowsConfig).toContain("Experimental template only");
  });
});
