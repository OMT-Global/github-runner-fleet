import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { describe, expect, test } from "vitest";

describe("release workflow", () => {
  test("publishes transactionally from explicit dispatch and can recover an existing digest", () => {
    const workflow = YAML.parse(
      fs.readFileSync(
        path.resolve(".github/workflows/release-image.yml"),
        "utf8"
      )
    ) as {
      on: Record<string, unknown>;
      permissions: Record<string, string>;
      jobs: Record<
        string,
        {
          "runs-on": string | string[];
          env: Record<string, string>;
          steps: Array<Record<string, unknown>>;
        }
      >;
    };

    const job = workflow.jobs.publish_and_verify;
    const steps = job.steps;
    const dispatch = workflow.on.workflow_dispatch as {
      inputs?: Record<string, { type?: string; default?: boolean }>;
    };

    expect(workflow.on).toHaveProperty("workflow_dispatch");
    expect(workflow.on).not.toHaveProperty("push");
    expect(workflow.permissions).toMatchObject({
      contents: "write",
      packages: "write",
      "id-token": "write",
      attestations: "write"
    });
    expect(job["runs-on"]).toBe("ubuntu-latest");
    expect(job.env).toMatchObject({
      GITHUB_PAT: "${{ secrets.GITHUB_TOKEN }}",
      SYNOLOGY_RUNNER_BASE_DIR: "/volume1/docker/github-runner-fleet"
    });
    expect(dispatch.inputs?.publish_project_release).toMatchObject({
      type: "boolean",
      default: true
    });

    expect(steps.some((step) => step.uses === "docker/setup-qemu-action@99012661954931238ded8c8b007157a8430204e1")).toBe(
      true
    );
    expect(steps.some((step) => step.uses === "docker/setup-buildx-action@f87e5991a6d7451dcb8d9637bfbc97413f497069")).toBe(
      true
    );
    expect(steps.some((step) => step.uses === "docker/login-action@8aa5831fb8d48d8f76594c7ddde61ae58019f550")).toBe(true);
    expect(
      steps.some((step) => step.uses === "sigstore/cosign-installer@881c63bd87e38389154debd8331404ce7ca8a3ab")
    ).toBe(true);
    expect(steps.some((step) => step.uses === "anchore/sbom-action@dfcb83b97731532d72be422cbc51ee64adb6fd56")).toBe(true);
    expect(
      steps.some((step) => step.uses === "actions/attest-build-provenance@v4")
    ).toBe(true);
    expect(
      steps.some(
        (step) =>
          typeof step.run === "string" &&
          step.run.includes("image_ref=${config.image.repository}:${config.image.tag}") &&
          step.run.includes("image_repo=${config.image.repository}")
      )
    ).toBe(true);
    expect(
      steps.some(
        (step) =>
          step.name === "Enforce runner release freshness" &&
          step.run === "pnpm check-runner-version -- --fail-after-days 21"
      )
    ).toBe(true);
    expect(
      steps.filter(
        (step) =>
          typeof step.run === "string" &&
          step.run.includes("Runner.Listener --version") &&
          step.run.includes("cat /.runner-version")
      )
    ).toHaveLength(2);
    expect(
      steps.some(
        (step) =>
          step.name === "Emit SLSA provenance" &&
          step.with &&
          (step.with as Record<string, unknown>)["subject-name"] ===
            "${{ steps.release_meta.outputs.image_repo }}" &&
          (step.with as Record<string, unknown>)["subject-digest"] ===
            "${{ steps.image_digest.outputs.digest }}"
      )
    ).toBe(true);
    expect(
      steps.some(
        (step) =>
          typeof step.run === "string" &&
          step.run.includes("./scripts/build-image.sh") &&
          step.run.includes("--push")
      )
    ).toBe(true);
    expect(
      steps.some(
        (step) =>
          typeof step.run === "string" &&
          step.run.includes("docker buildx imagetools inspect") &&
          step.run.includes("linux/amd64") &&
          step.run.includes("linux/arm64")
      )
    ).toBe(true);
    expect(
      steps.some(
        (step) =>
          step.name === "Sign image digest" &&
          typeof step.run === "string" &&
          step.run.includes("cosign sign")
      )
    ).toBe(true);
    const perPlatformSignIndex = steps.findIndex(
      (step) => step.name === "Sign per-platform image digests"
    );
    const perPlatformSignStep = steps[perPlatformSignIndex];
    expect(perPlatformSignIndex).toBeGreaterThan(-1);
    expect(String(perPlatformSignStep?.run)).toContain(
      "steps.release_meta.outputs.image_repo"
    );
    expect(String(perPlatformSignStep?.run)).toContain(
      "steps.image_digest.outputs.digest"
    );
    expect(String(perPlatformSignStep?.run)).not.toContain("steps.release_meta.outputs.image_ref");
    expect(String(perPlatformSignStep?.run)).toContain(".manifests[].digest");
    expect(String(perPlatformSignStep?.run)).toContain("cosign sign");
    expect(
      steps.some(
        (step) =>
          step.name === "Verify image signature and attestations" &&
          typeof step.run === "string" &&
          step.run.includes("cosign verify") &&
          step.run.includes("cosign verify-attestation")
      )
    ).toBe(true);
    expect(
      steps.some(
        (step) =>
          typeof step.run === "string" &&
          step.run.includes("pnpm validate-image")
      )
    ).toBe(true);
    expect(
      steps.some(
        (step) =>
          typeof step.run === "string" &&
          step.run.includes("package.json version") &&
          step.run.includes("config image tag")
      )
    ).toBe(true);
    expect(
      steps.some(
        (step) =>
          step.name === "guard main branch before any publish" &&
          typeof step.run === "string" &&
          step.run.includes('GITHUB_REF_NAME') &&
          step.run.includes("main") &&
          step.run.includes("release-image may only publish from main")
      )
    ).toBe(true);
    const releasePreflightIndex = steps.findIndex(
      (step) =>
        step.name === "Preflight immutable release state" &&
        typeof step.run === "string" &&
        step.run.includes("node scripts/release-guard.mjs preflight")
    );
    const imagePublishIndex = steps.findIndex(
      (step) =>
        typeof step.run === "string" &&
        step.run.includes("./scripts/build-image.sh") &&
        step.run.includes("--push")
    );
    expect(releasePreflightIndex).toBeGreaterThan(-1);
    expect(imagePublishIndex).toBeGreaterThan(releasePreflightIndex);
    const verifyIndex = steps.findIndex(
      (step) => step.name === "Verify image signature and attestations"
    );
    const promoteIndex = steps.findIndex(
      (step) => step.name === "Promote verified digest to final tag"
    );
    expect(String(steps[verifyIndex]?.run)).toContain('timeout --kill-after=10s 5m "$@"');
    expect(String(steps[verifyIndex]?.run)).toContain("verify signature cosign verify");
    expect(String(steps[verifyIndex]?.run)).toContain(
      "verify sbom cosign verify-attestation"
    );
    expect(perPlatformSignIndex).toBeLessThan(promoteIndex);
    expect(promoteIndex).toBeGreaterThan(verifyIndex);
    const runtimeIndices = steps.flatMap((step, index) => String(step.run).includes("Runner.Listener --version") ? [index] : []);
    expect(runtimeIndices).toHaveLength(2);
    const clearReferenceIndex = steps.findIndex(
      (step) => step.name === "Clear local digest reference between platform probes"
    );
    expect(clearReferenceIndex).toBeGreaterThan(runtimeIndices[0]);
    expect(clearReferenceIndex).toBeLessThan(runtimeIndices[1]);
    expect(steps[clearReferenceIndex].if).toBeUndefined();
    expect(steps[clearReferenceIndex]["continue-on-error"]).toBeUndefined();
    for (const index of runtimeIndices) {
      expect(index).toBeLessThan(promoteIndex);
      expect(index).toBeGreaterThan(verifyIndex);
      expect(String(steps[index].run)).toContain("image_repo }}@${{ steps.image_digest.outputs.digest");
      expect(String(steps[index].run)).toContain("EXPECTED_RUNNER_VERSION");
      expect(String(steps[index].run)).toContain("set -euo pipefail");
    }
    expect(String(steps[verifyIndex]?.run)).toContain("node scripts/release-guard.mjs source");
    expect(String(steps[verifyIndex]?.run)).toContain("--type slsaprovenance1");
    expect(String(steps[promoteIndex]?.run)).toContain(
      "docker buildx imagetools create"
    );
    expect(
      steps.some(
        (step) =>
          step.name === "Preserve verification diagnostics" &&
          step.if === "${{ always() }}" &&
          step.uses === "actions/upload-artifact@v7"
      )
    ).toBe(true);
    expect(
      steps.filter(
        (step) =>
          typeof step.run === "string" &&
          step.run.includes("command -v pgrep") &&
          step.run.includes("docker --version") &&
          step.run.includes("terraform version")
      )
    ).toHaveLength(2);
    expect(
      steps.some(
        (step) =>
          step.if === "${{ inputs.publish_project_release }}" &&
          typeof step.run === "string" &&
          step.run.includes("gh release create") &&
          step.run.includes("--generate-notes") &&
          step.run.includes("verification completed without mutation")
      )
    ).toBe(true);
  });
});

describe("release workflow supply chain", () => {
  test("pins every third-party action in the privileged release workflow to a commit SHA", () => {
    const raw = fs.readFileSync(path.resolve(".github/workflows/release-image.yml"), "utf8");
    const uses = [...raw.matchAll(/^\s*(?:-\s+)?uses:\s*(\S+)(.*)$/gm)].map((match) => ({
      ref: match[1],
      trailer: match[2].trim()
    }));
    const thirdParty = uses.filter(
      ({ ref }) => !ref.startsWith("./") && !ref.startsWith("actions/")
    );

    expect(thirdParty.length).toBeGreaterThanOrEqual(6);
    for (const { ref, trailer } of thirdParty) {
      expect(ref, `${ref} must be pinned to a full commit SHA`).toMatch(/^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/);
      expect(trailer, `${ref} needs a "# vX.Y.Z" comment for Dependabot`).toMatch(/^# v\d+\.\d+\.\d+$/);
    }
  });
});


describe("release runner freshness gate", () => {
  test("requires one mandatory 21-day check before immutable preflight and image publication", () => {
    const workflow = YAML.parse(
      fs.readFileSync(
        path.resolve(".github/workflows/release-image.yml"),
        "utf8"
      )
    ) as { jobs: Record<string, { steps: Array<Record<string, unknown>> }> };
    const job = workflow.jobs.publish_and_verify;
    expect(job).toBeDefined();
    const steps = job.steps;
    const checks = steps
      .map((step, index) => ({ step, index }))
      .filter(({ step }) =>
        step.name === "Enforce runner release freshness" ||
        (typeof step.run === "string" && step.run.includes("check-runner-version"))
      );
    expect(checks).toHaveLength(1);
    const check = checks[0]!;
    expect(check.step).toMatchObject({
      name: "Enforce runner release freshness",
      run: "pnpm check-runner-version -- --fail-after-days 21"
    });
    expect(check.step.if).toBeUndefined();
    expect(check.step["continue-on-error"]).toBeUndefined();

    const dependencies = [
      steps.findIndex((step) => String(step.uses).startsWith("actions/setup-node@")),
      steps.findIndex((step) => String(step.uses).startsWith("pnpm/action-setup@")),
      steps.findIndex((step) => step.run === "pnpm install --frozen-lockfile")
    ];
    for (const index of dependencies) {
      expect(index).toBeGreaterThan(-1);
      expect(index).toBeLessThan(check.index);
    }
    const preflight = steps.findIndex((step) =>
      step.name === "Preflight immutable release state" &&
      typeof step.run === "string" &&
      step.run.includes("node scripts/release-guard.mjs preflight")
    );
    const firstPush = steps.findIndex((step) =>
      typeof step.run === "string" &&
      step.run.includes("./scripts/build-image.sh") && step.run.includes("--push")
    );
    expect(preflight).toBeGreaterThan(-1);
    expect(firstPush).toBeGreaterThan(-1);
    expect(check.index).toBeLessThan(preflight);
    expect(check.index).toBeLessThan(firstPush);
  });
});
