# Shell-safe workflow cookbook

This guide is for downstream repositories that want to consume the runner contracts from this repo without guessing which jobs belong on shell-safe self-hosted Linux runners, Linux Docker runners, Windows Docker runners, the Lume macOS pool, and GitHub-hosted runners.

## Runner compatibility matrix

| Job class | Synology shell-only pool | Linux Docker pool | Windows Docker pool | Lume macOS pool | GitHub-hosted runners | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| Node install, lint, test, build | Yes | Yes | Case-by-case | Usually unnecessary | Yes | On Synology, use `OMT-Global/github-runner-fleet/actions/setup-shell-safe-node` instead of `actions/setup-node`. |
| Python 3.15 lint/test | Yes | Yes | Case-by-case | Optional | Yes | `actions/setup-python@v6` with `python-version: '3.15'` resolves locally on the Synology image. Other Python versions should stay hosted unless you control the full toolchain. |
| Terraform fmt/validate/init without cloud sidecars | Yes | Yes | Case-by-case | Optional | Yes | Keep plugin cache under `RUNNER_TEMP` or another writable container-local path. |
| Docs checks, markdown lint, shell validation | Yes | Yes | Case-by-case | Optional | Yes | Good fit for the shell-only pool when the job only needs baked-in CLI tools. |
| Release image builds, Buildx, QEMU, registry publish | No | Yes | No | No | Yes | Use Linux Docker for trusted private workloads; keep untrusted or public fork builds hosted. |
| Docker daemon, `docker build`, `docker compose`, service containers | No | Yes | Windows containers only | No | Yes | The Synology runner class intentionally avoids Docker socket mounts and does not support service containers. |
| `container:` jobs | No | Yes | Windows containers only | No | Yes | Use Docker-capable private planes for trusted repos; use hosted runners for untrusted code. |
| Browser/UI/E2E jobs needing extra distro packages | No | Case-by-case | Case-by-case | Sometimes | Yes | Prefer hosted runners unless the self-hosted requirement is explicit and owned. |
| macOS signing, Xcode builds, Swift/macOS validation | No | No | No | Yes | Yes | Use the Lume pool when you need a self-hosted macOS environment. |
| Public fork pull requests | No | No | No | No | Yes | Keep fork PRs on GitHub-hosted runners so untrusted code does not land on self-hosted infrastructure. |

## Routing rules

Use these rules when deciding where a workflow job should run:

- Use GitHub-hosted runners for all public repository jobs, including trusted branches, tags and releases.
- Use `runs-on: [self-hosted, linux, shell-only, private]` for trusted private shell-safe jobs that can run on either Synology or Linux Docker.
- Use `runs-on: [self-hosted, synology, shell-only, private]` when preserving existing Synology-labeled private jobs and allowing Linux Docker overflow.
- Use `runs-on: [self-hosted, linux, docker-capable, private]` for trusted private Linux jobs that need Docker, `container:`, or service containers.
- Use `runs-on: [self-hosted, windows, docker-capable, private]` only for trusted private Windows container work.
- Use `runs-on: [self-hosted, macOS, ARM64]` only when you intentionally target the Lume macOS pool and control the repo trust boundary.
- Keep pull requests from forks on GitHub-hosted runners.
- Keep any untrusted workflow using `container:`, `services:`, browsers, Docker daemon access, Buildx, or extra distro package assumptions on GitHub-hosted runners.
- Prefer a split workflow over forcing one runner class to handle incompatible jobs.

## Reusable org workflows

Downstream repos can consume the canonical governance lanes without copying YAML:

```yaml
jobs:
  ci:
    uses: OMT-Global/github-runner-fleet/.github/workflows/rg-ci.yml@v0.2.3
    with:
      runner-class: hosted

  security:
    permissions:
      contents: read
      actions: read
      pull-requests: read
      security-events: write
    uses: OMT-Global/github-runner-fleet/.github/workflows/rg-security.yml@v0.2.3
    # Set false only when the caller repository does not provide Dependency Graph.
    with:
      enable-dependency-review: true
      enforce-osv: true

  release:
    if: startsWith(github.ref, 'refs/tags/v')
    uses: OMT-Global/github-runner-fleet/.github/workflows/rg-release.yml@v0.2.3
    permissions:
      contents: read
      packages: write
      id-token: write
      attestations: write
    with:
      image-ref: ghcr.io/omt-global/example:${{ github.ref_name }}
```

The [v0.2.3 release](https://github.com/OMT-Global/github-runner-fleet/releases/tag/v0.2.3)
points to `cca08b8fd32f75d60404396ab2c7452aae4d9ebb`. For an immutable reference,
replace `@v0.2.3` with `@cca08b8fd32f75d60404396ab2c7452aae4d9ebb` in each call.
Keep `runner-class: hosted` for public repositories. The published version predates
the change that made `shell-safe-public` an alias for hosted execution.

The [published caller smoke](../.github/workflows/reusable-workflow-smoke.yml)
checks the tag against this commit and calls all three workflows by SHA on
GitHub-hosted runners. It runs on changes to the example or smoke contract
in same-repository PRs from contributors, or by manual dispatch. The release
job builds a scratch fixture with `publish: false`. GitHub still requires the
caller to grant the published release workflow's declared permissions. No
registry credentials or other inherited secrets are needed. The separate
[CI workflow](../.github/workflows/ci.yml) tests local workflow changes.

Every external action inside these workflows is pinned to a full commit SHA. The
human-readable version comments are maintained by Dependabot, but the resolved
workflow dependency remains immutable between reviewed updates.

## Recipe: trusted Node job on the Synology shell-only pool

Use this only in a private repository for trusted code that needs Node and standard shell tooling.

```yaml
name: shell-safe node ci

on:
  push:
    branches: [main]
  pull_request:

jobs:
  test_trusted:
    if: github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository
    runs-on:
      - self-hosted
      - linux
      - shell-only
      - private
    env:
      RUNNER_TEMP: /tmp/github-runner-temp
      RUNNER_TOOL_CACHE: /opt/hostedtoolcache
      AGENT_TOOLSDIRECTORY: /opt/hostedtoolcache
    steps:
      - uses: actions/checkout@v6
      - run: mkdir -p "$RUNNER_TEMP" "$RUNNER_TOOL_CACHE"
      - uses: pnpm/action-setup@v5
        with:
          version: 10.32.1
      - uses: OMT-Global/github-runner-fleet/actions/setup-shell-safe-node@main
        with:
          node-version: 26.13.1
      - run: pnpm install --frozen-lockfile
      - run: pnpm lint
      - run: pnpm test
```

Why this pattern exists:

- `actions/setup-node` can fail on the shell-only Synology pool when extracting archives onto restrictive mounts.
- The bundled setup action stays within the runner's supported contract.

## Recipe: trusted jobs on self-hosted, fork PRs on GitHub-hosted

This is an optional split for private repositories. In a public repository, use the hosted runner for every job.

```yaml
name: split trust ci

on:
  push:
    branches: [main]
  pull_request:

jobs:
  test_self_hosted_trusted:
    if: github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository
    runs-on:
      - self-hosted
      - linux
      - shell-only
      - private
    env:
      RUNNER_TEMP: /tmp/github-runner-temp
      RUNNER_TOOL_CACHE: /opt/hostedtoolcache
      AGENT_TOOLSDIRECTORY: /opt/hostedtoolcache
    steps:
      - uses: actions/checkout@v6
      - run: mkdir -p "$RUNNER_TEMP" "$RUNNER_TOOL_CACHE"
      - uses: pnpm/action-setup@v5
        with:
          version: 10.32.1
      - uses: OMT-Global/github-runner-fleet/actions/setup-shell-safe-node@main
        with:
          node-version: 26.13.1
      - run: pnpm install --frozen-lockfile
      - run: pnpm lint
      - run: pnpm test

  test_public_fork_pr:
    if: github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name != github.repository
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6
      - uses: pnpm/action-setup@v5
        with:
          version: 10.32.1
      - uses: actions/setup-node@v6
        with:
          node-version: '24'
          cache: pnpm
      - run: pnpm install --frozen-lockfile
      - run: pnpm lint
      - run: pnpm test
```

In private repositories use the hosted lane for untrusted code. Do not use this split in a public repository.

## Recipe: Python 3.15 on shell-safe self-hosted Linux

Use this when the job only needs the built-in Python toolchain shipped in the runner image.

```yaml
jobs:
  python312_trusted:
    if: github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository
    runs-on:
      - self-hosted
      - linux
      - shell-only
      - private
    env:
      RUNNER_TEMP: /tmp/github-runner-temp
      RUNNER_TOOL_CACHE: /opt/hostedtoolcache
      AGENT_TOOLSDIRECTORY: /opt/hostedtoolcache
    steps:
      - uses: actions/checkout@v6
      - run: mkdir -p "$RUNNER_TEMP" "$RUNNER_TOOL_CACHE"
      - uses: actions/setup-python@v6
        with:
          python-version: '3.15'
      - run: python --version
      - run: python -m pip install -r requirements-dev.txt
      - run: pytest
```

Boundary condition:

- If you need Python 3.11, 3.13, or a matrix across versions, keep those lanes on GitHub-hosted runners unless you intentionally build and own a wider self-hosted contract.

## Recipe: Terraform validation on shell-safe self-hosted Linux

```yaml
jobs:
  terraform_validate_trusted:
    if: github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository
    runs-on:
      - self-hosted
      - linux
      - shell-only
      - private
    env:
      RUNNER_TEMP: /tmp/github-runner-temp
      TF_PLUGIN_CACHE_DIR: /tmp/github-runner-temp/terraform-plugin-cache
    steps:
      - uses: actions/checkout@v6
      - run: mkdir -p "$RUNNER_TEMP" "$TF_PLUGIN_CACHE_DIR"
      - run: terraform fmt -check
      - run: terraform init -backend=false
      - run: terraform validate
```

This works well for pure CLI Terraform jobs. If the workflow also builds containers, talks to Docker, or needs sidecar services, split those parts onto the Linux Docker private plane for trusted repos or back to GitHub-hosted runners for untrusted code.

## Recipe: Lume macOS contract job

Use the Lume pool for self-hosted macOS work such as Swift validation, Xcode-dependent checks, or other tasks that explicitly need a macOS guest.

```yaml
jobs:
  macos_trusted:
    if: github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository
    runs-on:
      - self-hosted
      - macOS
      - ARM64
    steps:
      - uses: actions/checkout@v6
      - uses: pnpm/action-setup@v5
        with:
          version: 10.32.1
      - uses: actions/setup-node@v6
        with:
          node-version: '24'
          cache: pnpm
      - run: pnpm install --frozen-lockfile
      - run: pnpm lint
      - run: pnpm test
      - run: swift --version
```

Use the hosted `macos-latest` image instead when the repository does not need self-hosted state or when you want GitHub-managed isolation for untrusted code.

## Force jobs back to GitHub-hosted runners when

- the workflow uses `container:` and is not trusted private work assigned to a Docker-capable plane
- the workflow uses `services:` and is not trusted private work assigned to a Docker-capable plane
- the job requires Docker daemon access, Buildx, or QEMU and is not trusted private Linux Docker work
- the job needs browsers or large sets of distro packages not already present in the runner contract
- the change comes from a public fork or another untrusted source
- the job depends on a language/version combination outside the documented self-hosted contract
