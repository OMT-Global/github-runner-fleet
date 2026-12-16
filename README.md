# GitHub Runner Fleet

[![OpenSSF Scorecard](https://api.securityscorecards.dev/projects/github.com/OMT-Global/github-runner-fleet/badge)](https://securityscorecards.dev/viewer/?uri=github.com/OMT-Global/github-runner-fleet)

Self-hosted GitHub runner infrastructure for Synology shell-only pools, Linux Docker hosts, Windows Docker hosts, and ephemeral Lume macOS VMs.

> Shell-only by design on Synology, ephemeral by default across the fleet, and explicit about what belongs on self-hosted capacity versus GitHub-hosted runners.

## Quick Links

- [Synology quick start](#synology-quick-start)
- [Linux Docker pool](#linux-docker-pool)
- [Windows Docker pool](#windows-docker-pool)
- [Lume macOS pool](#lume-macos-pool)
- [Supported workload matrix](#supported-workload-matrix)
- [Workflow cookbook](docs/workflow-cookbook.md)
- [Linux Docker examples](docs/linux-docker-pool.md)
- [Private-repo parity guide](docs/private-repo-parity.md)
- [Tier A runner policy](docs/tier-a-runner-policy.md)
- [Tier A rollout ledger](docs/tier-a-rollout-ledger.md)
- [Release image flow](#publishing-a-release-image)
- [Event-driven autoscaling](docs/autoscale-webhook.md)
- [Roadmap](ROADMAP.md)

## Roadmap Snapshot

| Status | Focus | Tracking |
| --- | --- | --- |
| Now | Release integrity, artifact parity, and runner freshness | [#149](https://github.com/OMT-Global/github-runner-fleet/issues/149)–[#151](https://github.com/OMT-Global/github-runner-fleet/issues/151) |
| Now | Drain, teardown, deadline, and audit reliability | [#152](https://github.com/OMT-Global/github-runner-fleet/issues/152)–[#156](https://github.com/OMT-Global/github-runner-fleet/issues/156) |
| Next | Reusable CI, security, and release workflows | [#117](https://github.com/OMT-Global/github-runner-fleet/issues/117) |
| Next | Event-driven autoscaling | [#119](https://github.com/OMT-Global/github-runner-fleet/issues/119) |
| Policy | Keep public macOS jobs on GitHub-hosted runners and Lume groups private | [#166](https://github.com/OMT-Global/github-runner-fleet/issues/166) |

The roadmap doc keeps the operator view short; the GitHub issues are the execution-level source of truth.

## Why This Exists

- Keep Synology runner capacity locked to shell-safe workloads instead of gradually drifting into privileged Docker-host territory.
- Give private repos a release-backed Linux Docker plane, plus an explicitly experimental Windows template for lab validation.
- Give the org a second execution plane for macOS-native jobs through pooled Lume VMs without baking long-lived GitHub credentials into the base image.
- Make runner policy explicit in config and docs so downstream repos can tell, up front, which jobs belong on this fleet and which jobs should stay on GitHub-hosted runners.

## Fleet At A Glance

| Plane | Runtime | Best For | Explicitly Not For |
| --- | --- | --- | --- |
| Synology Linux pools | Ephemeral containers built from a multi-arch runner image | shell jobs, JS actions, Python `3.15`, Terraform, docs and validation work | Docker socket jobs, `container:` jobs, service containers, privileged workloads |
| Linux Docker pool | Ephemeral runner containers on a dedicated Linux Docker host | `container:` jobs, service containers, Docker daemon workflows, Buildx, Kind, heavier Linux integration | untrusted public fork PRs, macOS-native jobs, turning Synology into a Docker host |
| Windows Docker template (experimental) | Unreleased example configuration for a separately managed Windows Docker host | configuration rendering and controlled lab evaluation | production workloads, release-backed installs, or any assumption that the example image is published by this project |
| Lume macOS pool | Ephemeral VM clones from a sealed macOS base image | macOS-native build and test lanes that need a real macOS host | long-lived snowflake VMs, secrets baked into the base image, ad hoc manual drift |

## Topology

```mermaid
flowchart LR
  Dev["Operator / CI maintainer"] --> CLI["github-runner-fleet CLI"]
  CLI --> CFG["config/pools.yaml, config/linux-docker-runners.yaml, config/windows-runners.yaml, or config/lume-runners.yaml"]
  CLI --> GH["GitHub Actions API"]
  CLI --> SYN["Synology DSM via synology-api"]
  CLI --> LDH["Linux Docker host via ssh"]
  CLI --> WDH["Windows Docker host via ssh"]
  CLI --> LUME["Lume on a host Mac"]
  SYN --> SLOTS["Ephemeral Linux runner slots"]
  LDH --> DOCKER["Docker-capable Linux runner slots"]
  WDH --> WINDOCKER["Docker-capable Windows runner slots"]
  LUME --> MACS["Ephemeral macOS runner VMs"]
  SLOTS --> JOBS["One job per runner"]
  DOCKER --> JOBS
  WINDOCKER --> JOBS
  MACS --> JOBS
```

## Supported Workload Matrix

| Job Type | Synology shell-only pool | Linux Docker pool | Windows Docker pool | Lume macOS pool | GitHub-hosted still recommended |
| --- | --- | --- | --- | --- | --- |
| Node/npm validation | Yes | Yes | Yes | Yes | Optional |
| Python `3.15` workflows | Yes | Yes | Case-by-case | Yes | Optional |
| Terraform CLI validation | Yes | Yes | Case-by-case | Yes | Optional |
| Docs and shell scripts | Yes | Yes | Case-by-case | Yes | Optional |
| macOS-native build/test lanes | No | No | No | Yes | Optional |
| Windows-native build/test lanes | No | No | Yes | No | Optional |
| Multi-arch image publishing | No | Yes | No | No | Optional |
| `container:` jobs or service containers | No | Yes | Yes for Windows containers | No | Optional |
| Docker daemon workflows | No | Yes | Yes for Windows containers | No | Optional |
| Browser stacks and heavy system deps | Usually no | Case-by-case | Case-by-case | Case-by-case | Often |

## What You Get

- A custom multi-arch runner image based on the official `actions/runner` tarballs
- Built-in shell-job baseline tooling:
  - Node.js `26.13.1` (LTS)
  - Python `3.15`
  - Terraform `1.17.2`
  - Go `1.27.4`
  - Docker CLI for the dedicated Linux Docker plane
  - `git`, `bash`, `tar`, `zstd`, and `procps`
- No Docker socket mounts on the Synology shell-only plane
- No privileged containers
- No host-network mode
- One Synology organization runner pool by default: `synology-private`.
- One Linux Docker pool by default:
  - `linux-docker-private`
- The sample Synology config starts with four private runner slots. All public repository jobs use GitHub-hosted runners.

The Synology shell-only class supports shell jobs, JavaScript actions, composite actions, the bundled shell-safe Node setup action, built-in Python `3.15` workflows, local `actions/setup-python@v6` resolution for Python `3.15`, and Terraform CLI workflows. Docker-based actions, `container:` jobs, and service containers belong on the dedicated Linux Docker plane instead.

## Repo Layout

- [config/pools.yaml](config/pools.yaml): non-secret pool config
- [config/linux-docker-runners.yaml](config/linux-docker-runners.yaml): Docker-capable Linux pool config
- [config/windows-runners.yaml](config/windows-runners.yaml): Docker-capable Windows pool config
- [docs/linux-docker-pool.md](docs/linux-docker-pool.md): examples for `container:`, `services:`, and Docker daemon workflows
- [docs/bootstrap/aws-account-bootstrap.md](docs/bootstrap/aws-account-bootstrap.md): checklist for bringing a new AWS account into the deployment path
- [docker/Dockerfile](docker/Dockerfile): runner image build
- [docker/runner-entrypoint.sh](docker/runner-entrypoint.sh): ephemeral registration and cleanup flow
- [src/cli.ts](src/cli.ts): config validation, compose rendering, and runner release helpers

## Runner Telemetry

Each runner pool can opt into OpenTelemetry by adding a `telemetry` block. When enabled, rendered Compose services and Lume runner exports include standard `OTEL_*` variables for the runner process. The collector endpoint stays configurable through deployment env interpolation, so the same non-secret pool config can point to different remote targets per host or environment.

```yaml
telemetry:
  enabled: true
  endpoint: ${OTEL_EXPORTER_OTLP_ENDPOINT}
  protocol: http/protobuf
  headers: ${OTEL_EXPORTER_OTLP_HEADERS:-}
  tracesExporter: otlp
  metricsExporter: otlp
  logsExporter: otlp
  resourceAttributes:
    service.namespace: github-runner-fleet
```

Supported options are `endpoint`, `protocol` (`grpc` or `http/protobuf`), `headers`, `serviceName`, `tracesExporter`, `metricsExporter`, `logsExporter`, and `resourceAttributes`. Keep auth-bearing headers in `.env` or the target host environment, not in committed config. If `telemetry.enabled` is `true`, validation requires `endpoint`.

## Synology Quick Start

1. Copy `.env.example` to `.env` and set GitHub auth. Prefer `GITHUB_APP_ID`, `GITHUB_APP_INSTALLATION_ID`, and `GITHUB_APP_PRIVATE_KEY`; keep `GITHUB_PAT` only as the fallback path.
2. Edit `config/pools.yaml` for your organization, runner groups, and repository access policy.
3. Install dependencies:

```bash
pnpm install
```

4. Validate the config:

```bash
pnpm validate-config -- --config config/pools.yaml --env .env
```

5. Validate that each configured GitHub runner group exists and that its selected-repository policy exactly matches the config:

```bash
pnpm validate-github -- --config config/pools.yaml --env .env
```

This catches missing groups, visibility/public-access drift, missing assignments, and unexpected repository access before Synology starts containers that would otherwise enter a restart loop.

To add missing declared repository assignments and verify them with a fresh API read:

```bash
pnpm reconcile-github-access -- --config config/pools.yaml --env .env --apply
```

The reconciliation is intentionally additive only. It fails closed on group-policy drift, repository redirects, and unexpected access; it never removes repositories or changes runner-group visibility/public-repository policy.

6. Render the Compose file from the current configuration. The repository root has no default Compose file. Keep generated files local and render them again after a config or release change.

```bash
pnpm render-compose -- --config config/pools.yaml --env .env --output docker-compose.generated.yml
```

The sample config uses `architecture: auto`, which lets Docker pull the native image variant from a multi-arch tag. If you pin `architecture` to `amd64` or `arm64`, Compose will force that platform explicitly.

If you set `resources.cpus` or `resources.pidsLimit`, `validate-config` and `render-compose` will warn because many Synology kernels reject Docker NanoCPUs, CPU CFS quotas, and PID cgroup limits. The sample config omits both limits for that reason.

7. Check the configured image against the [verified release](docs/release-recovery.md#published-linux-image). Synology and Linux Docker use the same published multi-architecture image. The following command checks that the tag exists in GHCR. See the release record for signature and attestation evidence.

```bash
pnpm validate-image -- --config config/pools.yaml --env .env
```

8. Deploy the generated compose file to Synology Container Manager and start the stack.

For a fully programmatic install from your workstation, this repo can also reuse your local [synology-api](https://github.com/N4S4/synology-api) checkout to stage the compose project and trigger `docker compose up -d` on the NAS through DSM Task Scheduler:

```bash
pnpm render-synology-project-manifest -- --config config/pools.yaml --env .env
pnpm install-synology-project -- --config config/pools.yaml --env .env
pnpm drain-pool -- --pool synology-private --plane synology --timeout 15m --format json --config config/pools.yaml --env .env
pnpm teardown-synology-project -- --config config/pools.yaml --env .env
```

That installer path:

- uploads `compose.yaml` plus a project-local `.env` into `SYNOLOGY_PROJECT_DIR`
- creates a one-shot root Task Scheduler task through `synology-api`
- runs `docker compose -p $COMPOSE_PROJECT_NAME up -d --force-recreate --remove-orphans`
- deletes the temporary scheduled task after completion

`install-synology-project` is the recreate/resize path. If you change [config/pools.yaml](config/pools.yaml) from four private runners to two, or from two public runners to six, rerun `pnpm install-synology-project ...` and the generated compose project will reconcile to the new slot counts. `--force-recreate` refreshes existing services, and `--remove-orphans` removes slots that no longer exist in the rendered compose file.

Use `pnpm drain-pool ...` before planned maintenance to remove idle runners from GitHub dispatch and wait for busy runners to finish. Teardown commands also accept `--drain --drain-timeout 15m` when you want that drain gate inline before `docker compose down`.

Use `pnpm prune-stale-runners -- --format json --env .env` to report offline GitHub runner registrations that are no longer expected by the configured pool slots. The command is a dry run by default and only deregisters those offline, non-busy ghost runners when you pass `--apply`.

Use `pnpm teardown-synology-project ...` when you want an explicit `docker compose down` on the NAS before reinstalling or when you want the runner project fully stopped.

It intentionally avoids undocumented `SYNO.Docker.Project create/import` calls. If the Synology Docker daemon can see the compose project normally, Container Manager should still surface it as a compose project after the install task runs.

## Linux Docker Pool

This repo now also carries a separate Linux control plane for Docker-capable private workloads under [config/linux-docker-runners.yaml](config/linux-docker-runners.yaml). It keeps the runner ephemeral and one-job-per-runner, but stages those runners on a dedicated Linux Docker host instead of the Synology NAS.

Use this plane for:

- `container:` jobs
- service containers
- Docker daemon and Buildx workflows
- Kind or heavier Linux integration suites

Useful Linux Docker commands:

```bash
pnpm validate-linux-docker-config -- --config config/linux-docker-runners.yaml --env .env
pnpm validate-linux-docker-github -- --config config/linux-docker-runners.yaml --env .env
pnpm render-linux-docker-compose -- --config config/linux-docker-runners.yaml --env .env --output docker-compose.linux-docker.yml
pnpm render-linux-docker-project-manifest -- --config config/linux-docker-runners.yaml --env .env
pnpm install-linux-docker-project -- --config config/linux-docker-runners.yaml --env .env
pnpm drain-pool -- --pool linux-private --plane linux-docker --timeout 15m --linux-config config/linux-docker-runners.yaml --env .env
pnpm teardown-linux-docker-project -- --config config/linux-docker-runners.yaml --env .env
```

The installer path uses `ssh` and `scp` to stage `compose.yaml`, a project-local `.env`, and a generated deployment script onto `LINUX_DOCKER_HOST`, then runs `docker compose up -d` or `docker compose down` there. Keep access key-based and host-managed; do not bake long-lived GitHub credentials into the runner image.

Remote commands are noninteractive and bounded. SSH connects within 15 seconds, detects an unresponsive connection after two 15-second keepalive intervals, and each SSH/SCP command has a five-minute wall-clock limit. Override the command boundary with `REMOTE_COMMAND_TIMEOUT_SECONDS`. Synology installer subprocesses default to 15 minutes via `LOCAL_INSTALL_TIMEOUT_SECONDS`. GitHub API calls use a 10-second request deadline with at most three attempts only for safe GET/DELETE operations; token POSTs are never blindly retried. Runner downloads allow 10 seconds to connect and 10 minutes total, while large Lume IPSW downloads allow 15 seconds to connect and two hours total. Lume file operations default to 60 seconds and runner sessions to 24 hours. Lume VM stop and delete in recycle paths are timeout-guarded (120s and 180s by default) so one hung VM operation cannot stall the pool, and each Lume slot worker runs a watchdog that probes guest listener health every 60 seconds. Their `*_TIMEOUT_SECONDS` environment variables can tune those finite boundaries for slower links.

Recommended workflow labels:

- Docker-capable private repos: `runs-on: [self-hosted, linux, docker-capable, private]`
- Legacy private Synology-labeled shell jobs can also land on Linux Docker runners because those runners advertise `synology` plus `shell-only`.

## Windows Docker Template (Experimental)

This repo carries an experimental Windows control-plane template under [config/windows-runners.yaml](config/windows-runners.yaml). The project does not currently build, publish, sign, or smoke-test a Windows image, and the example `ghcr.io/example/...-windows` reference is intentionally not part of the production release contract. Operators evaluating this template must supply and validate their own Windows image, Docker host, OpenSSH access, signing policy, and runtime proof.

Template validation commands:

```bash
pnpm validate-windows-config -- --config config/windows-runners.yaml --env .env
pnpm validate-windows-github -- --config config/windows-runners.yaml --env .env
pnpm render-windows-compose -- --config config/windows-runners.yaml --env .env --output docker-compose.windows.yml
pnpm render-windows-project-manifest -- --config config/windows-runners.yaml --env .env
```

Install, drain, and teardown commands remain available for controlled development, but they do not establish production support. A future production contract must add a project-owned Windows image, immutable signing and attestation, native runtime smoke proof, and release-version parity before this plane can be advertised for workloads.

Experimental workflow labels:

- Docker-capable Windows private repos: `runs-on: [self-hosted, windows, docker-capable, private]`

## Day-0 Operator Flow

1. Validate the config and GitHub runner groups before touching Synology, Linux Docker, Windows Docker, or Lume.
2. Render the manifest or compose output you intend to deploy.
3. Publish or verify the image tag before pointing a live pool at it.
4. Install or reconcile the target plane.
5. Run an acceptance workflow that matches the runner class you just changed.

## Publishing A Release Image

Use [release-image.yml](.github/workflows/release-image.yml) for published tags instead of relying on an ad hoc local push. The workflow runs on GitHub-hosted runners, not the Synology shell-only pool, because it needs multi-arch Buildx, QEMU, and registry publish support.

The release workflow:

- enforces that `package.json` version matches `config/pools.yaml` image tag
- validates `config/pools.yaml`
- runs the local `pnpm smoke-test` contract on `linux/amd64`
- publishes the configured tag from `config/pools.yaml`
- verifies the pushed tag with `docker buildx imagetools inspect`
- confirms both `linux/amd64` and `linux/arm64` are present
- signs the pushed digest with keyless cosign and attaches SPDX SBOM plus SLSA provenance attestations
- verifies the signature and attestations before release creation
- retries `pnpm validate-image` until the GitHub Packages API sees the new tag
- runs post-publish toolchain checks for both `linux/amd64` and `linux/arm64`
- automatically creates the matching GitHub release tag `v<version>` after successful publishes from `main`
- can still be dispatched manually from `main`; set `publish_project_release=true` to create the matching GitHub Release during a manual run

Only point [config/pools.yaml](config/pools.yaml) at a tag that this workflow has already published and verified.

Verify a released image before use:

```bash
cosign verify \
  --certificate-identity-regexp "https://github.com/OMT-Global/github-runner-fleet/.github/workflows/release-image.yml@refs/heads/main" \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  ghcr.io/omt-global/github-runner-fleet:<tag>
```

To keep the repository release and GHCR image tag aligned, merge the version bump to `main`. The release workflow first checks whether the matching repo release already exists; if it does, the automatic run fails before publishing an image so an existing GHCR version tag is not replaced. For a new version, the workflow publishes and verifies the image, then creates the matching repo tag and GitHub Release.

## Runtime Contract

- Each service handles one job, de-registers, and restarts cleanly.
- GitHub registration and removal both use short-lived runner tokens minted from either GitHub App installation auth or the fallback PAT.
- Rotate fallback PATs with `NEW_GITHUB_PAT=... pnpm rotate-token -- --dry-run` first. The command validates that the replacement PAT can see configured runner groups and mint organization registration tokens before any pool changes. Use `--apply` to drain Synology/Linux Docker runners while they are idle, redeploy with the replacement PAT, and emit `runner_token_rotated` audit entries. Lume pools are validated only because each VM receives the configured auth on boot.
- Public and private repos use separate runner groups and labels.
- `repositoryAccess: all` is the org-wide mode for a runner group.
- `repositoryAccess: selected` requires `allowedRepositories` and documents the intended selected-repo set for that pool.
- Public repos must not receive long-lived secrets from this runner class.
- GitHub enforces repo access on the runner group side; `validate-github` compares the complete live assignment with config, while `reconcile-github-access --apply` repairs only missing declared repositories and verifies the resulting state.
- The image keeps the official runner bundle under `/actions-runner` as a read-only source and copies it into a writable per-runner home under `RUNNER_STATE_DIR` before startup.
- The runner work tree is container-local at `RUNNER_WORK_DIR=/tmp/github-runner-work` so Actions temp extraction does not inherit Synology bind-mount ownership restrictions.
- The image exposes a dedicated container-local Actions temp directory at `RUNNER_TEMP=/tmp/github-runner-temp` and a hosted tool cache at `RUNNER_TOOL_CACHE=/opt/hostedtoolcache` so shell-safe tool bootstrap actions do not depend on Synology bind-mount ownership semantics.
- In root-fallback mode, the entrypoint will recreate those container-local runtime directories if Synology rejects an in-place permission refresh, instead of crashing the container during startup.
- On Synology bind mounts that reject `chown`, the entrypoint falls back to root runner execution with `RUNNER_ALLOW_RUNASROOT=1` so the service can still start cleanly from that writable runner home.
- The writable-home copy intentionally extracts without restoring archive ownership, so Synology mounts do not emit a `tar: Cannot change ownership ... Operation not permitted` line for every runner file.

## Automated Linux Pool Reconciliation

The pool controller updates ephemeral Linux runners between jobs. Configure a
released `ghcr.io/<owner>/<repo>:X.Y.Z` image on both planes. The controller
requires GitHub.com package, release, tag and attestation read access, runner
administration for drains, and a current GitHub CLI with `gh attestation verify`.
Configure registry pull access on the controller and each target host.

The controller resolves the GHCR package digest, checks the published stable
release and lightweight tag point to the same commit, and verifies signed SLSA
provenance for that digest from the hosted `release-image.yml` workflow on
`main` at that commit. It caches the pinned image on **every** target that needs
an update before starting any drain. A verification or pull failure leaves the
existing registrations and Compose files untouched.

Run the reconciler from a dedicated, trusted checkout after a verified release, or from a bounded host timer:

```bash
pnpm reconcile-linux-pool -- \
  --plane both \
  --env /etc/github-runner-fleet/.env \
  --config config/pools.yaml \
  --linux-config config/linux-docker-runners.yaml \
  --state /var/lib/github-runner-fleet/reconcile.json \
  --lock /var/run/github-runner-fleet-reconcile.lock \
  --timeout 15m
```

Use `--dry-run` to verify release identity and provenance without contacting
deployment hosts or draining runners. Before any planned reinstall (including
`--dry-run` and `--force`), the controller reads `.runner-version` at the verified
release commit, not from its own checkout. It requires the pin to appear in the
latest 50 upstream releases as a stable version. Missing data, unknown age of
a superseded pin, or 21 days since the first newer stable release blocks both
planes before pulling. Check release metadata or select a newer image and retry.
An unchanged deployment needs no additional freshness lookup.

A successful reinstall records the image
tag, package version ID and digest atomically per plane. A repeat signal skips
unchanged planes. Legacy state without a digest triggers one reinstall. Use
`--force` to reapply a verified release. After a drain timeout or deployment
failure, inspect the affected plane before retrying. Its state does not advance,
but idle registrations may already have been removed.

Choose `synology`, `linux-docker`, or `both`. A release controller or bounded
timer must use a shared state and lock path across invocations. Any existing
lock blocks reconciliation, even if its owner file is missing. After a crash,
confirm the owner process and remote tasks have stopped before clearing that
lock manually. The controller recreates drained services by digest and leaves
unmanaged orphan services alone. The `workflow_job: completed` webhook may
request reconciliation but must not mutate a live runner directly.

Recommended workflow labels:

- Private repos: `runs-on: [self-hosted, synology, shell-only, private]`
- Public repos: use GitHub-hosted runners, such as `runs-on: ubuntu-24.04`.

## Reusable Setup Actions

For Node projects on shell-only runners, use the bundled action instead of `actions/setup-node`:

```yaml
- uses: OMT-Global/github-runner-fleet/actions/setup-shell-safe-node@main
  with:
    node-version: 26.13.1
```

Use that action on self-hosted Synology runners where `actions/setup-node` would otherwise fail while extracting tool archives. Keep `actions/setup-node` on GitHub-hosted jobs.

The shell-only runner image directly supports these job profiles without Docker or service containers:

- Node `26` (LTS) plus `npm` with `actions/cache`
- Other Node lines when bootstrapped through `OMT-Global/github-runner-fleet/actions/setup-shell-safe-node`
- Python `3.15` plus `pip` with `actions/cache`
- `actions/setup-python@v6` when `python-version: '3.15'`
- Terraform `1.17.2` plus plugin-cache directories under `RUNNER_TEMP`
- Bash/docs validation jobs that only need the standard CLI toolchain

For Python projects, the runner image already carries Python `3.15` and exposes that exact interpreter through `RUNNER_TOOL_CACHE`, so `actions/setup-python@v6` with `python-version: '3.15'` resolves locally on these runners instead of attempting a distro-specific download. Repos that only need `3.15` can stay on the shell-only pool. Repos with Python version matrices should keep the non-`3.15` lanes on GitHub-hosted runners and only route the built-in `3.15` lane to self-hosted runners.

The Linux image is based on Debian 13 (trixie) and also includes the upstream Go `1.27.4` toolchain (checksum-pinned), `gcc`, `pkg-config`, and `libsqlite3-dev` for supported CGO workloads. The release smoke test compiles a SQLite-linked CGO fixture as the unprivileged `runner` user on the target platform. Projects requiring other native libraries should install or provide those dependencies explicitly rather than assuming the runner image contains arbitrary build packages.

For OpenClaw Ouro style workflows, the Node/npm validators, docs checks, Python `3.15` linting, Terraform validation, and smoke scripts that stay within bash plus the baked-in toolchain belong on Synology. `container:`, `services:`, browser, and Docker-daemon jobs belong on the Linux Docker plane. macOS-native lanes belong on Lume.

## Lume macOS Pool

This repo now also carries a separate host-side control plane for pooled macOS runner VMs under [config/lume-runners.yaml](config/lume-runners.yaml). This is not a macOS container path. `lume` runs full macOS VMs, and the host scripts recycle per-slot VM clones from a sealed base VM so the job host itself is ephemeral.

The Lume flow is:

- create and seal a base VM such as `macos-runner-base`
- run [scripts/lume/reconcile-pool.sh](scripts/lume/reconcile-pool.sh) on the host MacBook
- let each slot clone boot, receive bootstrap assets over `lume ssh`, register one ephemeral runner in `macos-private`, run one job, and get destroyed

Slot workers are supervised by a zombie-listener watchdog. A cloned slot never reuses runner registration from the base image or a prior generation: the guest bootstrap kills inherited `Runner.Listener`/`Runner.Worker` processes, removes stale `.runner`/`.credentials` state (audit events `stale_runner_process_killed` and `stale_runner_registration_removed`), and always re-runs `config.sh` with a fresh ephemeral registration token. While the bootstrap session runs, the slot worker probes the guest over `lume ssh` every `LUME_WATCHDOG_INTERVAL_SECONDS` (60s default). A listener whose `_diag` output has been silent for more than `LUME_WATCHDOG_STALE_SECONDS` (900s) while matching jobs are queued (`pnpm lume-queued-jobs`), or for more than `LUME_WATCHDOG_HARD_STALE_SECONDS` (3600s) regardless of queue visibility, is declared a zombie: the worker logs the verdict, writes a `runner_zombie_recycled` audit event, terminates the bootstrap session, and recycles the slot VM without host-side `pkill`. `LUME_WATCHDOG_MAX_PROBE_FAILURES` (3) consecutive failed probes recycle the slot as `runner_unreachable_recycled`. `lume stop`/`lume delete` in recycle paths are timeout-guarded via `LUME_VM_STOP_TIMEOUT_SECONDS` (120s) and `LUME_VM_DELETE_TIMEOUT_SECONDS` (180s); a hung stop escalates to killing the tracked `lume run` process so one poisoned VM operation cannot stall the pool.

Optional `pool.slotRunnerGroups` maps one-based slot numbers to runner-group names.
For example, `slotRunnerGroups: {"2": macos-isolated}` retains the pool's
`runnerGroup` default for slot 1 while each new slot-2 registration uses the
override. Zero, non-integer, and out-of-pool slot keys are rejected. Telemetry
reports the effective slot group.

Lume pools always carry the `private` label and reject `public` in any case.
Use GitHub-hosted macOS runners for public repositories. Before starting workers,
run `validate-lume-github` to check the default group and every slot override.
Each group must explicitly report `allows_public_repositories: false` in GitHub.
An authenticated `doctor lume` performs the same check. Without GitHub auth,
`doctor` skips it. These read-only checks neither change access nor run
automatically during installation. Configure repository access and workflow
restrictions separately.

Keep machine-specific overrides outside source control. Existing workers load
configuration at startup; drain/restart only the affected idle worker using
the normal operational procedure. This source change does not restart a host,
allocate runners, or grant repository access.

Useful Lume commands:

```bash
pnpm validate-lume-config -- --config config/lume-runners.yaml --env .env
pnpm validate-lume-github -- --config config/lume-runners.yaml --env .env
pnpm render-lume-runner-manifest -- --config config/lume-runners.yaml --env .env --slot 1
pnpm lume-queued-jobs -- --config config/lume-runners.yaml --env .env --slot 1
pnpm install-lume-project -- --lume-config config/lume-runners.yaml --env .env --format json
pnpm teardown-lume-project -- --lume-config config/lume-runners.yaml --env .env --format json
pnpm drain-pool -- --pool macos-private --plane lume --timeout 15m --lume-config config/lume-runners.yaml --env .env
bash scripts/lume/create-base-vm.sh --config config/lume-runners.yaml --env .env
bash scripts/lume/setup-base-vm.sh --config config/lume-runners.yaml --env .env
bash scripts/lume/provision-base-vm.sh --config config/lume-runners.yaml --env .env
bash scripts/lume/reconcile-pool.sh --config config/lume-runners.yaml --env .env
bash scripts/lume/status.sh --config config/lume-runners.yaml --env .env
bash scripts/lume/install-runtime.sh
bash scripts/lume/install-launch-agent.sh
sudo bash scripts/lume/install-system-launch-daemons.sh --disable-user-lume-agent
```

Keep the Lume runner env file outside git and locked down with `chmod 600`. The host controller reads that file and copies it into each guest VM just before starting the guest bootstrap. Do not bake GitHub credentials into the base VM image. The default runner build comes from `.runner-version`; an explicit `RUNNER_VERSION` is intended only for controlled compatibility testing. The host passes the guest the archive's SHA-256 from `.runner-checksums`, and the guest refuses to install a runner whose archive (fresh or cached) does not match. A per-pool `runnerVersion` that the manifest does not cover must also set `RUNNER_SHA256`.

The launchd installers publish a source-independent controller runtime under `~/Library/Application Support/github-runner-fleet/controller/current` and point the Lume pool job at that path. Runtime `.env` remains beside that controller at `~/Library/Application Support/github-runner-fleet/controller/.env`, is mode `0600`, and is preserved when the source checkout moves or the installer is rerun. Override the runtime root with `GITHUB_RUNNER_FLEET_RUNTIME_ROOT` if this Mac needs a different stable location.

`scripts/lume/provision-base-vm.sh` also installs and verifies an available iOS Simulator runtime after Xcode first-launch setup. Re-run the provisioner whenever Xcode or the sealed base image changes; consumer jobs should verify the runtime, but should not need to download the multi-gigabyte platform into each ephemeral slot.

If launchd reports `Bootstrap failed: 5: Input/output error`, check the disabled override first with `launchctl print-disabled system | rg github-runner-fleet` or `launchctl print-disabled gui/$(id -u) | rg github-runner-fleet`. The installers clear their own disabled overrides before bootstrapping; the system installer only disables the per-user Lume jobs after the root services load successfully.

`create-base-vm.sh` now caches the macOS IPSW under `LUME_RUNNER_BASE_DIR/cache/` by default so rebuilding the base image does not re-download the restore image every time. Override that path with `LUME_RUNNER_IPSW_PATH` if you want the cache elsewhere. If unattended setup drifts or gets interrupted, rerun `scripts/lume/setup-base-vm.sh` against the existing base VM instead of deleting and recreating it.

The Lume base-VM provisioner installs the checksum-pinned Sparkle release tools at `/Users/lume/.local/share/omt-tools/sparkle/2.9.4/bin/` and the pool advertises `sparkle-release` only after that base VM is rebuilt. Run `scripts/lume/provision-base-vm.sh`, then drain and reconcile the pool before routing a workflow to `runs-on: [self-hosted, private, macOS, ARM64, xcode, sparkle-release]`. Sparkle tools are public build dependencies; do not put Apple signing material, notarization credentials, or private Sparkle EdDSA keys in the base VM.

## Security Notes

- No extra NAS shares should be mounted into the runner services.
- Do not publish ports from the runner containers.
- Keep resource limits enabled in `config/pools.yaml`.
- Prefer memory-only limits on Synology. Only set `resources.cpus` or `resources.pidsLimit` if you have verified your NAS kernel supports Docker CPU CFS quotas and PID cgroup limits.
- Do not add Compose `init: true` for these services. The image already uses `tini`, and double-init setups on Synology produce noisy subreaper warnings.
- Do not enable public repository access on self-hosted runner groups.
- Keep the Docker socket restricted to the dedicated Linux Docker host. Do not mount it into the Synology shell-only plane.
- Keep all public repository jobs on GitHub-hosted runners. Self-hosted runner groups are for trusted private workflows.
- Treat Docker-capable runner groups as host-control boundaries because they mount the Docker socket or Windows named pipe.
- Keep `LUME_GUEST_PASSWORD` out of git and rotate the base VM guest credential when rebuilding or resealing Lume images.

## Useful Commands

```bash
pnpm doctor -- full --env .env
pnpm doctor -- synology --env .env
pnpm doctor -- linux-docker --env .env
pnpm doctor -- windows-docker --env .env
pnpm doctor -- lume --env .env
pnpm validate-linux-docker-config -- --config config/linux-docker-runners.yaml --env .env
pnpm validate-linux-docker-github -- --config config/linux-docker-runners.yaml --env .env
pnpm validate-config -- --config config/pools.yaml --env .env
pnpm validate-github -- --config config/pools.yaml --env .env
pnpm reconcile-github-access -- --config config/pools.yaml --env .env --apply
pnpm validate-image -- --config config/pools.yaml --env .env
pnpm drain-pool -- --pool synology-private --plane synology --timeout 15m --format json --config config/pools.yaml --env .env
pnpm render-linux-docker-compose -- --config config/linux-docker-runners.yaml --env .env --output docker-compose.linux-docker.yml
pnpm render-linux-docker-project-manifest -- --config config/linux-docker-runners.yaml --env .env
pnpm install-linux-docker-project -- --config config/linux-docker-runners.yaml --env .env
pnpm teardown-linux-docker-project -- --config config/linux-docker-runners.yaml --env .env
pnpm render-compose -- --config config/pools.yaml --env .env --output docker-compose.generated.yml
pnpm render-synology-project-manifest -- --config config/pools.yaml --env .env
pnpm install-synology-project -- --config config/pools.yaml --env .env
pnpm teardown-synology-project -- --config config/pools.yaml --env .env
pnpm install-lume-project -- --lume-config config/lume-runners.yaml --env .env
pnpm teardown-lume-project -- --lume-config config/lume-runners.yaml --env .env
pnpm check-runner-version -- --env .env
pnpm runner-release-manifest -- --env .env
pnpm runner-release-manifest -- --env .env --checksums   # .runner-checksums lines from GitHub's asset digests
pnpm smoke-test
```

## Observability

`pnpm doctor` keeps its normal stdout report, and also emits one structured JSON log line per check to stderr. Controller commands such as `scale`, `drain-pool`, and project install or teardown commands also log action lifecycle and drain progress as JSON lines on stderr. Each line includes `level`, `msg`, `plane`, `pool`, and `ts` fields so log collectors can ingest the output without parsing the human report.

Metrics are opt-in. Set `METRICS_ENDPOINT` to an HTTP endpoint to receive Prometheus text-format samples for doctor check results, pool slot counts, and runner token fetch duration measurements:

```bash
METRICS_ENDPOINT=https://metrics.example.internal/ingest pnpm doctor -- full --env .env
```

## Local Smoke Test

Run this from a machine with a live Docker daemon and Buildx support:

```bash
pnpm smoke-test
```

The smoke test:

- builds the local runner image
- verifies the built-in Python `3.15` tool-cache entry resolves to the baked-in interpreter
- starts a mock GitHub token API on an isolated Docker network
- mounts stubbed `config.sh` and `run.sh` files into `/actions-runner` as the read-only runner source
- verifies registration token fetch, runner config flags, run invocation, remove token fetch, and cleanup for both the normal runner-user mode and the Synology-style root-fallback mode

Useful overrides:

```bash
DOCKER_CONTEXT=colima pnpm smoke-test
SMOKE_PLATFORM=linux/amd64 pnpm smoke-test
SMOKE_KEEP_ARTIFACTS=1 pnpm smoke-test
```

## Troubleshooting Starting Points

- `pnpm doctor -- full --env .env` for one preflight/status summary across Synology, Linux Docker, Windows Docker, and Lume checks
- `pnpm validate-linux-docker-config -- --config config/linux-docker-runners.yaml --env .env` for Docker-capable Linux pool schema and label validation
- `pnpm validate-linux-docker-github -- --config config/linux-docker-runners.yaml --env .env` for Docker-capable Linux runner-group verification
- `pnpm render-linux-docker-project-manifest -- --config config/linux-docker-runners.yaml --env .env` for the remote Linux Docker install plan before you push it
- `pnpm validate-config -- --config config/pools.yaml --env .env` for schema, resource, and policy mismatches
- `pnpm validate-github -- --config config/pools.yaml --env .env` for missing groups, policy drift, or repository-assignment drift
- `pnpm reconcile-github-access -- --config config/pools.yaml --env .env --apply` for additive-only repair of missing declared repository assignments
- `pnpm prune-stale-runners -- --format json --env .env` for dry-run stale offline runner cleanup across configured pool groups
- `pnpm validate-image -- --config config/pools.yaml --env .env` for GHCR tag drift before deploy
- `pnpm validate-lume-config -- --config config/lume-runners.yaml --env .env` for macOS pool config validation
- `bash scripts/lume/status.sh --config config/lume-runners.yaml --env .env` for current host-side Lume slot state
- [docs/private-repo-parity.md](docs/private-repo-parity.md) for routing rules and the remaining GitHub-hosted gaps
- [docs/linux-docker-pool.md](docs/linux-docker-pool.md) for Docker-capable workflow examples and host expectations
- [ROADMAP.md](ROADMAP.md) for the next diagnostic surfaces planned in this repo

## Manual Acceptance Checklist

- Build and launch both pools on the Synology NAS
- Validate and install the Linux Docker pool on the dedicated Docker host
- Verify both runner groups appear online in GitHub
- Verify the Linux Docker runner group appears online with the `docker-capable` label contract
- Verify selected-repository assignments and public-access policy exactly match `config/pools.yaml`
- Verify the generated compose file does not pin `platform:` unless you intentionally forced `architecture`
- Run a private-repo shell workflow with secrets
- Run a private-repo `container:` or `services:` workflow on the Linux Docker plane
- Run a public-repo shell workflow without secrets
- Run a self-hosted workflow that uses `OMT-Global/github-runner-fleet/actions/setup-shell-safe-node@<ref>`
- Run a self-hosted workflow that uses `actions/setup-python@v6` with `python-version: '3.15'`
- Verify `python3 --version` reports `3.15.x` and `terraform version` reports `1.17.2`
- Confirm each job de-registers the runner and the service restarts cleanly
- Confirm there is no Docker socket mount in the rendered compose file
