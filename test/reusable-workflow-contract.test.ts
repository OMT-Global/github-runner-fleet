import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import YAML from "yaml";

const reusableFiles = ["rg-ci.yml", "rg-security.yml", "rg-release.yml"];

describe("reusable workflow consumer contract", () => {
  test("pins every external action to a full commit SHA", () => {
    for (const file of reusableFiles) {
      const document = YAML.parse(read(`.github/workflows/${file}`)) as {
        jobs: Record<string, { steps?: Array<{ uses?: string }> }>;
      };
      const uses = Object.values(document.jobs)
        .flatMap((job) => job.steps ?? [])
        .flatMap((step) => step.uses ? [step.uses] : []);
      expect(uses.length, file).toBeGreaterThan(0);
      for (const action of uses) {
        expect(action, `${file}: ${action}`).toMatch(/^[^@]+@[0-9a-f]{40}$/);
      }
    }
  });

  test("routes privileged and untrusted-safe lanes to hosted runners", () => {
    const security = parse("rg-security.yml");
    const release = parse("rg-release.yml");
    const ci = parse("rg-ci.yml");
    expect(security.jobs.security["runs-on"]).toBe("ubuntu-24.04");
    expect(release.jobs.release["runs-on"]).toBe("ubuntu-24.04");
    expect(ci.jobs.hosted["runs-on"]).toBe("ubuntu-24.04");
    expect(ci.jobs["shell-safe-public"]["runs-on"]).toBe("ubuntu-24.04");
    expect(ci.jobs["shell-safe-public"].steps).toEqual(ci.jobs.hosted.steps);
  });

  test("exercises local workflow changes separately from the published release", () => {
    const ci = parse("ci.yml");
    for (const job of ["ci", "security", "release"]) {
      const caller = ci.jobs[`reusable_${job}_smoke`];
      expect(caller.needs).toBe("reusable_contract_changes");
      expect(caller.uses).toBe(`./.github/workflows/rg-${job}.yml`);
    }
  });

  test("stops before running consumers if the public tag moved or is unavailable", () => {
    const guard = parse("reusable-workflow-smoke.yml").jobs["published-ref"];
    const [step] = guard.steps as Array<{ env: Record<string, string>; run: string }>;
    const { RELEASE_SHA: sha } = step.env;
    function verify(remote: string, exitCode: number) {
      // Exercise the workflow script without allowing network access in the test.
      const stub = `git() {
        [[ "$*" == "ls-remote --exit-code https://github.com/OMT-Global/github-runner-fleet.git refs/tags/$RELEASE_TAG" ]] || return 2
        printf '%s\\trefs/tags/%s\\n' "$REMOTE_SHA" "$RELEASE_TAG"
        return "$EXIT_CODE"
      }`;
      return spawnSync("bash", ["-c", `${stub}\n${step.run}`], {
        env: { ...step.env, REMOTE_SHA: remote, EXIT_CODE: String(exitCode), PATH: "/usr/bin:/bin" },
        encoding: "utf8"
      }).status;
    }
    expect(verify(sha, 0)).toBe(0);
    expect(verify("f".repeat(40), 0)).toBe(1);
    expect(verify(sha, 2)).toBe(2);
  });

  test("calls the reviewed commit for each documented release workflow", () => {
    const smoke = parse("reusable-workflow-smoke.yml");
    const guard = smoke.jobs["published-ref"];
    const [step] = guard.steps as Array<{ env: Record<string, string>; run: string }>;
    const { RELEASE_TAG: tag, RELEASE_SHA: sha } = step.env;
    expect(sha).toMatch(/^[a-f0-9]{40}$/);
    expect(tag).toMatch(/^v\d+\.\d+\.\d+$/);
    expect(guard.if).toContain("github.event.pull_request.head.repo.full_name == github.repository");
    const cookbook = read("docs/workflow-cookbook.md");
    expect(cookbook).toContain(sha);
    for (const job of ["ci", "security", "release"]) {
      const workflow = `OMT-Global/github-runner-fleet/.github/workflows/rg-${job}.yml`;
      const caller = smoke.jobs[job];
      expect(cookbook).toContain(`${workflow}@${tag}`);
      expect(caller.needs).toBe("published-ref");
      expect(caller.uses).toBe(`${workflow}@${sha}`);
      expect(caller.secrets).toBeUndefined();
    }
    expect(smoke.jobs.ci.with).toEqual({ "runner-class": "hosted" });
    expect(smoke.jobs.security.with).toEqual({
      "enable-dependency-review": false,
      "enforce-osv": false
    });
    expect(smoke.jobs.release.with).toMatchObject({
      publish: false,
      dockerfile: "test/fixtures/reusable-workflow.Dockerfile",
      platforms: "linux/amd64"
    });
    expect(smoke.jobs.release.permissions).toEqual({
      contents: "read", packages: "write", "id-token": "write", attestations: "write"
    });
  });
});

function parse(file: string): { jobs: Record<string, Record<string, unknown>> } {
  return YAML.parse(read(`.github/workflows/${file}`));
}

function read(relativePath: string): string {
  return fs.readFileSync(path.resolve(relativePath), "utf8");
}
