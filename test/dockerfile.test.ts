import fs from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";

describe("Dockerfile packaging", () => {
  test("installs procps when the healthcheck uses pgrep", () => {
    const dockerfile = fs.readFileSync(
      path.resolve("docker/Dockerfile"),
      "utf8"
    );

    expect(dockerfile).toContain('CMD pgrep -f "Runner.Listener" > /dev/null || exit 1');
    expect(dockerfile).toMatch(/\bprocps\b/);
  });

  test("pins the shell-runner toolchain and Actions cache paths", () => {
    const dockerfile = fs.readFileSync(
      path.resolve("docker/Dockerfile"),
      "utf8"
    );

    expect(dockerfile).toContain("FROM --platform=$TARGETPLATFORM python:3.15-slim-trixie");
    expect(dockerfile).not.toContain("ARG RUNNER_VERSION");
    expect(dockerfile).toContain("COPY .runner-version .runner-checksums /");
    expect(dockerfile).toContain('runner_version="$(cat /.runner-version)"');
    expect(dockerfile).toContain("ARG NODE_VERSION=26.13.1");
    expect(dockerfile).toContain("ARG COREPACK_VERSION=0.36.0");
    expect(dockerfile).toContain('npm install --global --no-fund --no-audit --no-update-notifier "corepack@\${COREPACK_VERSION}"');
    expect(dockerfile.indexOf("corepack --version")).toBeGreaterThan(dockerfile.indexOf('"corepack@\${COREPACK_VERSION}"'));
    expect(dockerfile).not.toContain("/opt/node18");
    expect(dockerfile).toContain('tar -xJf "${node_archive}" -C /opt/node --strip-components=1');
    expect(dockerfile).toContain("ARG TERRAFORM_VERSION=1.17.2");
    expect(dockerfile).toContain("ARG GO_VERSION=1.27.4");
    expect(dockerfile).toMatch(/^ARG GO_SHA256_AMD64=[0-9a-f]{64}$/m);
    expect(dockerfile).toMatch(/^ARG GO_SHA256_ARM64=[0-9a-f]{64}$/m);
    expect(dockerfile).toContain(`printf '%s  %s\\n' "\${go_sha256}" "\${go_archive}" | sha256sum -c -`);
    expect(dockerfile).not.toContain("golang-go");
    expect(dockerfile).not.toMatch(/download\.docker\.com\/linux\/debian bookworm/);
    expect(dockerfile).toContain("RUNNER_TEMP=/tmp/github-runner-temp");
    expect(dockerfile).toContain("RUNNER_TOOL_CACHE=/opt/hostedtoolcache");
    expect(dockerfile).toContain("AGENT_TOOLSDIRECTORY=/opt/hostedtoolcache");
    expect(dockerfile).toContain(
      "COPY scripts/lib/github-runner-common.sh /usr/local/lib/github-runner-common.sh"
    );
    expect(dockerfile).toContain("COPY docker/runner-entrypoint.sh /usr/local/bin/runner-entrypoint.sh");
    expect(dockerfile).toContain('python_cache_root="${RUNNER_TOOL_CACHE}/Python/${python_version}"');
    expect(dockerfile).toContain('ln -sfn /usr/local "${python_cache_root}/${python_arch}"');
    expect(dockerfile).toContain(': > "${python_cache_root}/${python_arch}.complete"');
    expect(dockerfile).toMatch(/\btar\b/);
    expect(dockerfile).toMatch(/\bzstd\b/);
    expect(dockerfile).toContain("node-v${NODE_VERSION}-linux-${node_arch}.tar.xz");
    expect(dockerfile).toContain(
      "terraform_${TERRAFORM_VERSION}_linux_${terraform_arch}.zip"
    );
  });

  test("smoke-tests a non-root CGO SQLite build", () => {
    const smoke = fs.readFileSync(path.resolve("scripts/smoke-test.sh"), "utf8");

    expect(smoke).toContain("verify_cgo_sqlite_build");
    expect(smoke).toContain("--user runner");
    expect(smoke).toContain("CGO_ENABLED=1 go build");
    expect(smoke).toContain("pkg-config --exists sqlite3");
    expect(smoke).toContain("#cgo pkg-config: sqlite3");
  });

  test("keeps the release smoke test connected to a real Docker daemon", () => {
    const smoke = fs.readFileSync(path.resolve("scripts/smoke-test.sh"), "utf8");

    expect(smoke).toContain("-v /var/run/docker.sock:/var/run/docker.sock");
    expect(smoke).toContain("/usr/local/bin/verify-docker-api.sh");
    expect(fs.readFileSync("docker/Dockerfile", "utf8")).toContain(
      "COPY --chmod=0755 docker/verify-docker-api.sh /usr/local/bin/verify-docker-api.sh"
    );
    expect(smoke).toContain('printf "docker-api-smoke\\n" > "${build_dir}/marker"');
    expect(smoke).toContain("COPY marker /marker");
    expect(smoke).toContain("docker build --tag github-runner-fleet-api-smoke:local");
  });

  test("builds images only with the canonical runner version", () => {
    const buildScript = fs.readFileSync(
      path.resolve("scripts/build-image.sh"),
      "utf8"
    );

    expect(buildScript).toContain('${ROOT_DIR}/.runner-version');
    expect(buildScript).toContain("conflicts with canonical");
    expect(buildScript).not.toContain('--build-arg "RUNNER_VERSION=');
  });

  test("adds a Windows Server Core runner image with PowerShell entrypoint", () => {
    const dockerfile = fs.readFileSync(
      path.resolve("docker/Dockerfile.windows"),
      "utf8"
    );

    expect(dockerfile).toContain("mcr.microsoft.com/windows/servercore:ltsc2022");
    expect(dockerfile).not.toContain("ARG RUNNER_VERSION");
    expect(dockerfile).toContain("COPY .runner-version C:/.runner-version");
    expect(dockerfile).toContain(
      "$runnerVersion = (Get-Content C:\\.runner-version -Raw).Trim()"
    );
    expect(dockerfile).toContain("choco install -y git nodejs-lts powershell-core");
    expect(dockerfile).toContain("actions-runner-win-x64-");
    expect(dockerfile).toContain("COPY docker/runner-entrypoint.ps1 C:/runner-entrypoint.ps1");
    expect(dockerfile).toContain("ENTRYPOINT");
  });
});
