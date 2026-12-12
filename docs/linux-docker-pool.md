# Linux Docker Pool

This plane exists for private-repo workflows that need real Linux Docker semantics while also being eligible for shared shell-safe Linux jobs.

## What It Runs

- `container:` jobs
- service containers
- Docker daemon workflows
- Buildx and image assembly lanes
- Kind and heavier Linux integration tests

## What It Does Not Replace

- NAS-only operational jobs that should not run on the Linux Docker host
- Lume for macOS-native jobs
- GitHub-hosted runners for public repositories or broad hosted image convenience

## Default Contract

- Runner group: `linux-docker-private`
- Labels: `self-hosted`, `linux`, `shell-only`, `synology`, `docker-capable`, and `private`
- Execution model: one job per runner, ephemeral registration, short-lived GitHub tokens, dedicated Docker host

Use GitHub-hosted runners for every public repository job.

## Docker compatibility and private pool refresh

Before registration, the runner executes `docker version` under the same account
as the job. The [negotiated client API](https://docs.docker.com/reference/cli/docker/version/)
and the server API must both be at least 1.44. The client must also fall within
the daemon's supported API range. Set `DOCKER_MIN_SERVER_API_VERSION` higher
to require a newer daemon. A failed negotiation or malformed report stops
registration. Check socket access and the versions in the container log before
retrying.

The [v0.2.3 release smoke test](https://github.com/OMT-Global/github-runner-fleet/actions/runs/44623935742/job/135912648070)
reported Docker CLI 29.10.0 and Engine 29.4.2, both using API 1.54, and built a
scratch image. That run covered the release build environment. The stricter
startup and smoke checks apply to images built from this revision onward.

To refresh the dedicated private pool, follow these steps.

1. Verify the [release digest and provenance](release-recovery.md), then check
   that the rendered Compose file targets the reviewed image and private pool.
2. Drain each affected pool and wait for busy jobs to complete. For the default
   pool, run `pnpm drain-pool -- --pool linux-docker-private --plane linux-docker --linux-config config/linux-docker-runners.yaml --env .env --timeout 15m`.
   Stop if draining fails or times out.
3. Run the install command below with `LINUX_DOCKER_INSTALL_PULL_IMAGES=true`
   and `LINUX_DOCKER_INSTALL_FORCE_RECREATE=true` to pull the image and recreate
   services. Restarting existing containers reuses their old image.
4. Check the installed image digest against the release, confirm fresh runner
   registrations and inspect the Docker preflight logs. Run a private workflow
   that executes `docker version` and `docker build` before resuming normal work.

## Operator Commands

```bash
pnpm doctor -- linux-docker --env .env --linux-docker-config config/linux-docker-runners.yaml
pnpm validate-linux-docker-config -- --config config/linux-docker-runners.yaml --env .env
pnpm validate-linux-docker-github -- --config config/linux-docker-runners.yaml --env .env
pnpm linux-docker-status -- --config config/linux-docker-runners.yaml --env .env --result .tmp/linux-docker-status.json
pnpm render-linux-docker-compose -- --config config/linux-docker-runners.yaml --env .env --output docker-compose.linux-docker.yml
pnpm render-linux-docker-project-manifest -- --config config/linux-docker-runners.yaml --env .env
pnpm install-linux-docker-project -- --config config/linux-docker-runners.yaml --env .env --status-output .tmp/linux-docker-status.json
pnpm teardown-linux-docker-project -- --config config/linux-docker-runners.yaml --env .env --status-output .tmp/linux-docker-status.json
```

`install-linux-docker-project` and `teardown-linux-docker-project` use `ssh` and `scp` to stage the compose project on `LINUX_DOCKER_HOST`, then run a generated deployment script on that host. Use SSH keys or agent forwarding; do not bake credentials into the runner image.

Use `pnpm doctor -- linux-docker ...` for preflight validation and `pnpm linux-docker-status ...` to inspect the latest saved install or teardown result after a remote run.

## Example Workflow Placements

Container jobs:

```yaml
runs-on: [self-hosted, linux, docker-capable, private]
container:
  image: node:26-trixie
steps:
  - uses: actions/checkout@v6
  - run: node --version
```

Service containers:

```yaml
runs-on: [self-hosted, linux, docker-capable, private]
services:
  postgres:
    image: postgres:16
    env:
      POSTGRES_PASSWORD: postgres
steps:
  - uses: actions/checkout@v6
  - run: pnpm test:integration
```

Docker daemon / Buildx:

```yaml
runs-on: [self-hosted, linux, docker-capable, private]
steps:
  - uses: actions/checkout@v6
  - run: docker buildx version
  - run: docker build -t app:test .
```
