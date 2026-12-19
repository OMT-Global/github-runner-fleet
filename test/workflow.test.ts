import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { describe, expect, test } from "vitest";

const shellSafePublicRunner = ["self-hosted", "linux", "shell-only", "public"];
const hostedOrdinaryRunner = "ubuntu-24.04";

describe("CI workflow", () => {
  test("bootstraps pinned Node before ordinary hosted extended validation jobs", () => {
    const workflow = YAML.parse(
      fs.readFileSync(
        path.resolve(".github/workflows/extended-validation.yml"),
        "utf8"
      )
    ) as {
      jobs: Record<string, Record<string, unknown>>;
    };

    for (const jobName of ["fast-checks", "extended-checks"]) {
      const job = workflow.jobs[jobName];
      expect(job["runs-on"]).toBe(hostedOrdinaryRunner);
      const steps = job.steps as Array<Record<string, unknown>>;
      const setupNodeIndex = steps.findIndex(
        (step) => step.uses === "./actions/setup-shell-safe-node"
      );
      const scriptIndex = steps.findIndex(
        (step) =>
          typeof step.run === "string" &&
          step.run.includes("scripts/ci/run-")
      );

      expect(setupNodeIndex).toBeGreaterThan(-1);
      expect(setupNodeIndex).toBeLessThan(scriptIndex);
      expect(steps[setupNodeIndex]?.with).toMatchObject({
        "node-version": "26.13.1"
      });
    }
  });

  test("runs mutation testing on the pinned hosted runner and uploads the report", () => {
    const workflow = YAML.parse(
      fs.readFileSync(
        path.resolve(".github/workflows/extended-validation.yml"),
        "utf8"
      )
    ) as {
      jobs: Record<string, Record<string, unknown>>;
    };

    const mutationJob = workflow.jobs["mutation-tests"];
    const gateJob = workflow.jobs["extended-validation-gate"];
    const steps = mutationJob.steps as Array<Record<string, unknown>>;
    const setupNodeStep = steps.find(
      (step) => step.uses === "./actions/setup-shell-safe-node"
    );
    const mutationStep = steps.find(
      (step) => step.name === "Run mutation tests"
    );
    const artifactStep = steps.find(
      (step) => step.uses === "actions/upload-artifact@v7"
    );

    expect(mutationJob["runs-on"]).toBe(hostedOrdinaryRunner);
    expect(setupNodeStep?.with).toMatchObject({
      "node-version": "26.13.1"
    });
    expect(String(mutationStep?.run)).toContain("pnpm mutation-test");
    expect(artifactStep).toMatchObject({
      if: "always()",
      with: {
        name: "mutation-report",
        path: "reports/mutation/**",
        "if-no-files-found": "ignore"
      }
    });
    expect(gateJob.needs).toContain("mutation-tests");
  });

  test("runs drift detection only for scheduled or manual extended validation", () => {
    const workflow = YAML.parse(
      fs.readFileSync(
        path.resolve(".github/workflows/extended-validation.yml"),
        "utf8"
      )
    ) as {
      jobs: Record<string, Record<string, unknown>>;
    };

    const driftJob = workflow.jobs["drift-detect"];
    const gateJob = workflow.jobs["extended-validation-gate"];
    const steps = driftJob.steps as Array<Record<string, unknown>>;
    const setupNodeStep = steps.find(
      (step) => step.uses === "./actions/setup-shell-safe-node"
    );
    const detectStep = steps.find(
      (step) => step.name === "Compare desired and actual runner pool state"
    );

    expect(driftJob["runs-on"]).toBe("ubuntu-24.04");
    expect(driftJob.if).toBe(
      "github.event_name == 'schedule' || github.event_name == 'workflow_dispatch'"
    );
    expect(setupNodeStep?.with).toMatchObject({
      "node-version": "26.13.1"
    });
    expect(detectStep?.env).toMatchObject({
      GITHUB_PAT: "${{ secrets.RUNNER_FLEET_GITHUB_PAT }}",
      DRIFT_THRESHOLD: "${{ vars.DRIFT_THRESHOLD }}",
      DRIFT_NOTIFY_CHANNEL: "${{ vars.DRIFT_NOTIFY_CHANNEL }}"
    });
    expect(String(detectStep?.run)).toContain("pnpm drift-detect");
    expect(String(detectStep?.run)).toContain(
      '--threshold "${DRIFT_THRESHOLD:-0}"'
    );
    expect(gateJob.needs).toContain("drift-detect");
  });

  test("runs ordinary trusted CI on the pinned hosted runner", () => {
    const workflow = YAML.parse(
      fs.readFileSync(path.resolve(".github/workflows/ci.yml"), "utf8")
    ) as {
      jobs: Record<string, Record<string, unknown>>;
    };

    const trustedJob = workflow.jobs.test_self_hosted_trusted;
    const steps = trustedJob.steps as Array<Record<string, unknown>>;
    const setupNodeStep = steps.find(
      (step) => step.uses === "./actions/setup-shell-safe-node"
    );
    const setupNodeIndex = steps.findIndex(
      (step) => step.uses === "./actions/setup-shell-safe-node"
    );
    const pnpmStep = steps.find((step) => step.uses === "pnpm/action-setup@v6");
    const linuxDockerSteps = workflow.jobs.linux_docker_contract_trusted
      .steps as Array<Record<string, unknown>>;
    const linuxDockerSetupNodeStep = linuxDockerSteps.find(
      (step) => step.uses === "./actions/setup-shell-safe-node"
    );
    const forkSteps = workflow.jobs.test_public_fork_pr.steps as Array<
      Record<string, unknown>
    >;
    const forkSetupNodeStep = forkSteps.find(
      (step) => step.uses === "actions/setup-node@v7"
    );

    expect(trustedJob["runs-on"]).toBe(hostedOrdinaryRunner);
    expect(pnpmStep?.with).toMatchObject({
      version: "10.32.1"
    });
    expect(setupNodeStep?.with).toMatchObject({
      "node-version": "26.13.1"
    });
    expect(linuxDockerSetupNodeStep?.with).toMatchObject({
      "node-version": "26.13.1"
    });
    expect(forkSetupNodeStep?.with).toMatchObject({
      "node-version": "26"
    });
    expect(setupNodeIndex).toBeLessThan(steps.indexOf(pnpmStep ?? {}));
  });

  test("verifies the broader shell-safe toolchain contract on self-hosted runners", () => {
    const workflow = YAML.parse(
      fs.readFileSync(path.resolve(".github/workflows/ci.yml"), "utf8")
    ) as {
      jobs: Record<string, Record<string, unknown>>;
    };

    const contractJob = workflow.jobs.shell_safe_contract_trusted;
    const steps = contractJob.steps as Array<Record<string, unknown>>;
    const cacheStep = steps.find((step) => step.uses === "actions/cache@v6");
    const verifyToolchainStep = steps.find(
      (step) => step.name === "Verify built-in shell-safe toolchain"
    );
    const verifyCacheStep = steps.find(
      (step) => step.name === "Verify cache-aware commands"
    );

    expect(contractJob.if).toContain("github.event.repository.private == true &&");
    expect(contractJob.if).toContain(
      "vars.SHELL_SAFE_CONTRACT_ENABLED == 'true'"
    );
    expect(contractJob["runs-on"]).toEqual([
      "self-hosted",
      "synology",
      "shell-only",
      "private"
    ]);
    expect(contractJob.env).toMatchObject({
      RUNNER_TEMP: "/tmp/github-runner-temp",
      RUNNER_TOOL_CACHE: "/opt/hostedtoolcache",
      AGENT_TOOLSDIRECTORY: "/opt/hostedtoolcache",
      TF_PLUGIN_CACHE_DIR: "/tmp/github-runner-temp/terraform-plugin-cache"
    });
    expect(cacheStep?.with).toMatchObject({
      key: "${{ runner.os }}-shell-safe-contract-${{ hashFiles('docker/Dockerfile', '.github/workflows/ci.yml') }}"
    });
    expect(String(cacheStep?.with?.path)).toContain(".tmp/ci-shell-safe/npm");
    expect(String(cacheStep?.with?.path)).toContain(".tmp/ci-shell-safe/pip");
    expect(String(cacheStep?.with?.path)).toContain(
      "${{ env.TF_PLUGIN_CACHE_DIR }}"
    );
    expect(String(verifyToolchainStep?.run)).toContain("node --version");
    expect(String(verifyToolchainStep?.run)).toContain("python3.15 --version");
    expect(String(verifyToolchainStep?.run)).toContain("terraform version");
    expect(String(verifyCacheStep?.run)).toContain("python3.15 -m venv .venv-contract");
    expect(String(verifyCacheStep?.run)).toContain("npm config get cache");
    expect(String(verifyCacheStep?.run)).toContain(
      "terraform -chdir=.tmp/ci-shell-safe/terraform init -backend=false"
    );
  });

  test("keeps fork pull requests on GitHub-hosted runners", () => {
    const workflow = YAML.parse(
      fs.readFileSync(path.resolve(".github/workflows/ci.yml"), "utf8")
    ) as {
      jobs: Record<string, Record<string, unknown>>;
    };

    expect(workflow.jobs.test_public_fork_pr["runs-on"]).toBe("ubuntu-latest");
  });

  test("runs ordinary PR checks on the pinned hosted runner and gates same-repo and fork paths", () => {
    const workflow = YAML.parse(
      fs.readFileSync(path.resolve(".github/workflows/pr-fast-ci.yml"), "utf8")
    ) as {
      jobs: Record<string, Record<string, unknown>>;
    };

    const selfHostedJobs = [
      workflow.jobs["fast-checks"],
      workflow.jobs["validate-secrets"]
    ];
    for (const job of selfHostedJobs) {
      expect(job["runs-on"]).toBe(hostedOrdinaryRunner);
      expect(String(job.if)).toContain(
        "github.event.pull_request.head.repo.full_name == github.repository"
      );
    }
    const fastCheckSetupNodeStep = (
      workflow.jobs["fast-checks"].steps as Array<Record<string, unknown>>
    ).find((step) => step.uses === "./actions/setup-shell-safe-node");
    expect(fastCheckSetupNodeStep?.with).toMatchObject({
      "node-version": "26.13.1"
    });

    expect(workflow.jobs.changes["runs-on"]).toBe(hostedOrdinaryRunner);
    expect(workflow.jobs["hosted-fork-fast-checks"]["runs-on"]).toBe(
      "ubuntu-latest"
    );
    expect(String(workflow.jobs["hosted-fork-fast-checks"].if)).toContain(
      "github.event.pull_request.head.repo.full_name != github.repository"
    );
    expect(workflow.jobs["hosted-fork-validate-secrets"]["runs-on"]).toBe(
      "ubuntu-latest"
    );
    expect(String(workflow.jobs["hosted-fork-validate-secrets"].if)).toContain(
      "github.event.pull_request.head.repo.full_name != github.repository"
    );
    expect(workflow.jobs["ci-gate"].needs).toEqual(
      expect.arrayContaining([
        "fast-checks",
        "validate-secrets",
        "hosted-fork-fast-checks",
        "hosted-fork-validate-secrets"
      ])
    );
    expect(workflow.jobs["ci-gate"]["runs-on"]).toBe(hostedOrdinaryRunner);
  });

  test("classifies behavior, docs-only, and unknown PR changes fail-closed", () => {
    const workflow = YAML.parse(
      fs.readFileSync(path.resolve(".github/workflows/pr-fast-ci.yml"), "utf8")
    ) as {
      jobs: Record<string, Record<string, unknown>>;
    };

    const changes = workflow.jobs.changes;
    const filterStep = (changes.steps as Array<Record<string, unknown>>).find(
      (step) => step.uses === "dorny/paths-filter@v4"
    );
    const filters = String((filterStep?.with as Record<string, unknown>).filters);
    const fastChecks = workflow.jobs["fast-checks"];
    const forkChecks = workflow.jobs["hosted-fork-fast-checks"];
    const gateScript = String(
      (
        workflow.jobs["ci-gate"].steps as Array<Record<string, unknown>>
      ).find((step) => step.name === "Check required PR jobs")?.run
    );

    for (const behaviorPath of [
      "src/**",
      "test/**",
      "config/**",
      "docker/**",
      "actions/**",
      "package.json",
      "pnpm-lock.yaml"
    ]) {
      expect(filters).toContain(`- '${behaviorPath}'`);
      expect(filters).toContain(`- '!${behaviorPath}'`);
    }
    expect(filters).toContain("docs:");
    expect(filters).toContain("- 'docs/**'");
    expect(filters).toContain("unknown:");
    expect(filters).toContain("- '**'");
    expect(changes.outputs).toMatchObject({
      behavior: "${{ steps.filter.outputs.behavior }}",
      docs: "${{ steps.filter.outputs.docs }}",
      unknown: "${{ steps.filter.outputs.unknown }}"
    });
    for (const job of [fastChecks, forkChecks]) {
      expect(String(job.if)).toContain(
        "needs.changes.outputs.behavior == 'true'"
      );
      expect(String(job.if)).toContain(
        "needs.changes.outputs.unknown == 'true'"
      );
    }
    expect(gateScript).toContain(
      'if [[ "$BEHAVIOR_CHANGED" == "true" || "$UNKNOWN_CHANGED" == "true" ]]'
    );
    expect(gateScript).toContain(
      "INFO docs-only change; behavior checks are intentionally skipped"
    );
    expect(gateScript).toContain(
      "INFO no changed files; behavior checks are intentionally skipped"
    );
    expect(gateScript).not.toContain(
      "FAIL change classification produced no matching scope"
    );
    expect(gateScript).toContain(
      "INFO draft pull request; validation jobs are intentionally skipped"
    );
    expect(gateScript).toContain("expect_status fast-checks success");
    expect(gateScript).toContain("expect_status hosted-fork-fast-checks success");
  });

  test("keeps extended validation classification aligned with the PR gate", () => {
    const workflow = YAML.parse(
      fs.readFileSync(
        path.resolve(".github/workflows/extended-validation.yml"),
        "utf8"
      )
    ) as {
      jobs: Record<string, Record<string, unknown>>;
    };

    const changes = workflow.jobs.changes;
    const filterStep = (changes.steps as Array<Record<string, unknown>>).find(
      (step) => step.uses === "dorny/paths-filter@v4"
    );
    const filters = String((filterStep?.with as Record<string, unknown>).filters);

    expect(filters).toContain("behavior:");
    expect(filters).toContain("docs:");
    expect(filters).toContain("unknown:");
    expect(changes.outputs).toHaveProperty("behavior");
    expect(changes.outputs).toHaveProperty("docs");
    expect(changes.outputs).toHaveProperty("unknown");
    for (const jobName of ["fast-checks", "extended-checks", "mutation-tests"]) {
      const condition = String(workflow.jobs[jobName].if);
      expect(condition).toContain("needs.changes.outputs.behavior == 'true'");
      expect(condition).toContain("needs.changes.outputs.unknown == 'true'");
    }
  });

  test("records the package manager and CI commands actually used by the repository", () => {
    const bootstrap = YAML.parse(
      fs.readFileSync(path.resolve("project.bootstrap.yaml"), "utf8")
    ) as {
      archetype: { packageManager: string };
      ci: {
        nodeVersion: string;
        fastChecks: string[];
        extendedChecks: string[];
      };
    };

    expect(bootstrap.archetype.packageManager).toBe("pnpm");
    expect(bootstrap.ci.nodeVersion).toBe("26.13.1");
    expect(bootstrap.ci.fastChecks).toEqual([
      "lint",
      "test",
      "build",
      "secrets"
    ]);
    expect(bootstrap.ci.extendedChecks).toEqual([
      "extended-validation",
      "mutation-test",
      "drift-detect"
    ]);
  });

  test("runs runner-version freshness daily on a GitHub-hosted runner", () => {
    const workflow = YAML.parse(
      fs.readFileSync(
        path.resolve(".github/workflows/runner-version-freshness.yml"),
        "utf8"
      )
    ) as {
      on: Record<string, unknown>;
      permissions: Record<string, string>;
      jobs: Record<
        string,
        {
          "runs-on": string;
          permissions: Record<string, string>;
          steps: Array<Record<string, unknown>>;
        }
      >;
    };
    const job = workflow.jobs.freshness;
    const step = (name: string) => job.steps.find((candidate) => candidate.name === name);

    expect(workflow.on).toHaveProperty("schedule");
    expect(workflow.on).toHaveProperty("workflow_dispatch");
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(job["runs-on"]).toBe("ubuntu-24.04");
    expect(job.permissions).toEqual({ contents: "read", issues: "write" });
    expect(job.steps[0]).toMatchObject({
      uses: "actions/checkout@v7",
      with: { "persist-credentials": false }
    });
    expect(job.steps.some((candidate) => candidate.run === "pnpm install --frozen-lockfile --ignore-scripts")).toBe(true);
    expect(String(step("Fail before the disabled-update cutoff")?.run)).toContain(
      "pnpm --silent check-runner-version -- --fail-after-days 21 | tee"
    );
    expect(step("Open or update the tracking issue")?.if).toBe(
      "failure() && steps.check.outcome == 'failure'"
    );
    const alert = String(step("Open or update the tracking issue")?.run);
    expect(alert).toContain('--label "${TRACKING_LABEL}" --state open');
    expect(alert).toContain('gh issue comment "${existing}"');
    expect(step("Close the tracking issue once fresh")?.if).toBe("success()");
  });

  test("restricts Claude comment triggers to trusted repository actors", () => {
    const workflow = YAML.parse(
      fs.readFileSync(path.resolve(".github/workflows/claude.yml"), "utf8")
    ) as {
      jobs: Record<string, Record<string, unknown>>;
    };

    const claudeJob = workflow.jobs.claude;
    const condition = String(claudeJob.if);

    expect(claudeJob["runs-on"]).toBe(hostedOrdinaryRunner);
    expect(condition).toContain("github.event_name == 'workflow_dispatch'");
    expect(condition).toContain(
      "contains(fromJSON('[\"OWNER\",\"MEMBER\",\"COLLABORATOR\"]'), github.event.comment.author_association)"
    );
    expect(condition).toContain(
      "contains(fromJSON('[\"OWNER\",\"MEMBER\",\"COLLABORATOR\"]'), github.event.review.author_association)"
    );
    expect(condition).toContain("contains(github.event.comment.body, '@claude')");
    expect(condition).toContain("contains(github.event.review.body, '@claude')");
    expect(condition).not.toContain("FIRST_TIME_CONTRIBUTOR");
    expect(condition).not.toContain("CONTRIBUTOR");
    expect(condition).not.toContain("NONE");
  });

  test("renders the Linux Docker contract on the pinned hosted runner", () => {
    const workflow = YAML.parse(
      fs.readFileSync(path.resolve(".github/workflows/ci.yml"), "utf8")
    ) as {
      jobs: Record<string, Record<string, unknown>>;
    };

    const dockerJob = workflow.jobs.linux_docker_contract_trusted;
    const steps = dockerJob.steps as Array<Record<string, unknown>>;
    const renderStep = steps.find(
      (step) => step.name === "Render Linux Docker runner manifests"
    );

    expect(dockerJob["runs-on"]).toBe(hostedOrdinaryRunner);
    expect(String(renderStep?.run)).toContain("pnpm validate-linux-docker-config");
    expect(String(renderStep?.run)).toContain("pnpm render-linux-docker-compose");
    expect(String(renderStep?.run)).toContain(
      "pnpm render-linux-docker-project-manifest"
    );
  });

  test("keeps the Windows Docker contract opt-in for self-hosted Windows runners", () => {
    const workflow = YAML.parse(
      fs.readFileSync(path.resolve(".github/workflows/ci.yml"), "utf8")
    ) as {
      jobs: Record<string, Record<string, unknown>>;
    };

    const windowsJob = workflow.jobs.windows_contract_trusted;
    const steps = windowsJob.steps as Array<Record<string, unknown>>;
    const renderStep = steps.find(
      (step) => step.name === "Render Windows Docker runner manifests"
    );
    const syntaxStep = steps.find(
      (step) => step.name === "Validate Windows entrypoint syntax"
    );

    expect(windowsJob.if).toBeUndefined();
    expect(windowsJob["runs-on"]).toBe("ubuntu-latest");
    expect(String(renderStep?.run)).toContain("pnpm validate-windows-config");
    expect(String(renderStep?.run)).toContain("pnpm render-windows-compose");
    expect(String(renderStep?.run)).toContain(
      "pnpm render-windows-project-manifest"
    );
    expect(String(syntaxStep?.run)).toContain("docker/runner-entrypoint.ps1");
  });

  test("keeps the Lume macOS pool contract on GitHub-hosted runners", () => {
    const workflow = YAML.parse(
      fs.readFileSync(path.resolve(".github/workflows/ci.yml"), "utf8")
    ) as {
      jobs: Record<string, Record<string, unknown>>;
    };

    const lumeJob = workflow.jobs.lume_macos_contract_trusted;
    const steps = lumeJob.steps as Array<Record<string, unknown>>;
    const renderStep = steps.find(
      (step) => step.name === "Render Lume runner manifest"
    );
    const lifecycleStep = steps.find(
      (step) => step.name === "Exercise Lume project lifecycle"
    );
    const syntaxStep = steps.find(
      (step) => step.name === "Validate Lume shell scripts"
    );

    expect(lumeJob["runs-on"]).toBe("ubuntu-latest");
    expect(String(renderStep?.run)).toContain("pnpm validate-lume-config");
    expect(String(renderStep?.run)).toContain("pnpm render-lume-runner-manifest");
    expect(String(lifecycleStep?.run)).toContain("pnpm install-lume-project");
    expect(String(lifecycleStep?.run)).toContain("pnpm teardown-lume-project");
    expect(String(syntaxStep?.run)).toContain("bash -n scripts/guest/macos-runner-bootstrap.sh");
    expect(String(syntaxStep?.run)).toContain("bash -n scripts/lume/reconcile-pool.sh");
  });
});

describe("runner freshness report scope", () => {
  const scripts = () => {
    const workflow = YAML.parse(
      fs.readFileSync(
        path.resolve(".github/workflows/runner-version-freshness.yml"),
        "utf8"
      )
    ) as { jobs: { freshness: { steps: Array<Record<string, unknown>> } } };
    const steps = workflow.jobs.freshness.steps;
    return {
      alert: String(steps.find((step) => step.name === "Open or update the tracking issue")?.run),
      recovery: String(steps.find((step) => step.name === "Close the tracking issue once fresh")?.run)
    };
  };

  test("reports configured version evidence rather than deployed fleet state", () => {
    const { alert, recovery } = scripts();
    expect(alert).toContain("Configured runner version \\(.current)");
    expect(alert).toContain("first newer release \\(.supersededBy // .latest)");
    expect(alert).toContain('age in days: \\(.ageDays // "unknown")');
    expect(alert).toContain("latest \\(.latest)");
    expect(alert).toContain("Live runner versions and service state were not checked.");
    expect(alert).not.toContain("Deployed runner");
    expect(alert).toContain("without a usable JSON report");
    expect(alert).toContain("configuration or release lookup errors");
    expect(alert).toContain("freshness and live deployment remain unverified");
    expect(alert).toContain("configured `RUNNER_VERSION` (default `.runner-version`)");
    expect(alert).toContain("Verify live runner versions and rollout separately on every plane");
    expect(alert).toContain("this report does not verify deployment");
    expect(recovery).toContain("Configured-version freshness check passes for this run");
    expect(recovery).toContain("This closes only the configured-version alert");
    expect(recovery).toContain("live runner versions, rollout and service state were not verified");
    expect(recovery).toContain("Verify them separately.");
    expect(recovery).not.toContain("Runner freshness check passes again");
  });

  test("labels unknown, future, zero and past cutoffs as modeled, not observed routing", () => {
    const { alert } = scripts();
    expect(alert).toContain("Modeled 30-day disabled-update cutoff:");
    expect(alert).toContain('if .daysUntilCutoff == null then "timing unknown (release age unavailable)"');
    expect(alert).toContain('elif .daysUntilCutoff > 0 then "days remaining: \\(.daysUntilCutoff)"');
    expect(alert).toContain('else "days past cutoff: \\(0 - .daysUntilCutoff) (0 means at the cutoff)" end');
    expect(alert).not.toContain("GitHub stops routing jobs");
  });
});
