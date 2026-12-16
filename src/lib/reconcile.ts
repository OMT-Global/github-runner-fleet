import { assessRunnerFreshness } from "./runner-version.js";
import { buildGitHubApiHeaders, fetchRunnerReleases, githubRequest, verifyContainerImageTag } from "./github.js";
import { runBoundedCommand } from "./process.js";

export type LinuxReconcilePlane = "synology" | "linux-docker";

export interface ReconcilePlaneState {
  imageRef: string;
  versionId: number;
  // Legacy state recorded only a package version. Reconcile once to pin it.
  digest?: string;
  reconciledAt: string;
}

export interface LinuxReconcileState {
  version: 1;
  planes: Partial<Record<LinuxReconcilePlane, ReconcilePlaneState>>;
}

export interface ReconcileDecision {
  action: "apply" | "skip";
  reason: "forced" | "missing-state" | "image-changed" | "already-current";
}

export function decideLinuxReconcile(input: {
  current?: ReconcilePlaneState;
  desiredImageRef: string;
  verifiedVersionId: number;
  verifiedDigest: string;
  force?: boolean;
}): ReconcileDecision {
  if (input.force) {
    return { action: "apply", reason: "forced" };
  }
  if (!input.current) {
    return { action: "apply", reason: "missing-state" };
  }
  if (
    input.current.imageRef !== input.desiredImageRef ||
    input.current.versionId !== input.verifiedVersionId ||
    input.current.digest !== input.verifiedDigest
  ) {
    return { action: "apply", reason: "image-changed" };
  }
  return { action: "skip", reason: "already-current" };
}

// Release Image creates a lightweight tag and a release whose target_commitish
// is the exact main commit. Its generated release notes do not contain a digest.
export async function verifyLinuxRelease(apiUrl: string, token: string, imageRef: string) {
  const match = /^ghcr\.io\/([a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9._-]*):(\d+\.\d+\.\d+)$/.exec(imageRef);
  if (!match || apiUrl.replace(/\/+$/, "") !== "https://api.github.com") {
    throw new Error("reconciliation requires a GitHub.com release image ghcr.io/<owner>/<repo>:X.Y.Z");
  }
  const [, repository, version] = match;
  const { digest, versionId } = await verifyContainerImageTag(apiUrl, token, imageRef);
  if (!digest) {
    throw new Error(`GHCR returned no valid SHA-256 digest for ${imageRef}`);
  }

  const tag = `v${version}`;
  const get = async (endpoint: string) => {
    const response = await githubRequest(
      `https://api.github.com/repos/${repository}/${endpoint}`,
      { headers: buildGitHubApiHeaders(token) }
    );
    if (!response.ok) {
      throw new Error(`cannot verify ${repository}/${endpoint} (HTTP ${response.status})`);
    }
    return JSON.parse(await response.text());
  };
  const release = await get(`releases/tags/${tag}`);
  const source = release?.target_commitish;
  if (release?.tag_name !== tag || release.draft !== false || release.prerelease !== false ||
      !release.published_at || typeof source !== "string" || !/^[a-f0-9]{40}$/.test(source) ||
      release.html_url?.toLowerCase() !== `https://github.com/${repository}/releases/tag/${tag}`) {
    throw new Error(`expected a published stable release ${repository}@${tag} with a commit SHA`);
  }
  const ref = await get(`git/ref/tags/${tag}`);
  if (ref?.ref !== `refs/tags/${tag}` || ref.object?.type !== "commit" || ref.object.sha !== source) {
    throw new Error(`tag ${repository}@${tag} does not match release source ${source}`);
  }

  const signer = new URL(release.html_url).pathname.split("/").slice(1, 3).join("/");
  const pinnedRef = `ghcr.io/${repository}@${digest}`;
  runBoundedCommand("gh", [
    "attestation", "verify", `oci://${pinnedRef}`,
    "--hostname", "github.com", "--repo", signer,
    "--signer-workflow", `${signer}/.github/workflows/release-image.yml`,
    "--source-ref", "refs/heads/main", "--source-digest", source,
    "--predicate-type", "https://slsa.dev/provenance/v1",
    "--deny-self-hosted-runners"
  ], `release provenance verification failed for ${pinnedRef}`, {
    env: { ...process.env, GH_TOKEN: token }
  });

  // The controller may already have upgraded. Read the selected build's pin
  // only if at least one plane needs this release (including a dry run).
  const checkRunnerFreshness = async () => {
    try {
      const file = await get(`contents/.runner-version?ref=${source}`);
      if (file?.type !== "file" || file.encoding !== "base64" || typeof file.content !== "string") {
        throw new Error("expected a .runner-version file");
      }
      const content = file.content.replace(/\s/g, "");
      const bytes = Buffer.from(content, "base64");
      const pin = bytes.toString("utf8").trim();
      if (bytes.toString("base64") !== content || !/^\d+\.\d+\.\d+$/.test(pin)) {
        throw new Error("invalid .runner-version");
      }
      const releases = await fetchRunnerReleases(apiUrl, token);
      if (!releases.some((r) => !r.draft && !r.prerelease && r.version === pin)) {
        throw new Error(`cannot confirm stable runner ${pin} in recent release history`);
      }
      const status = assessRunnerFreshness(pin, releases);
      if (status.outdated && (status.ageDays === undefined || status.ageDays >= 21)) {
        const age = status.ageDays === undefined ? "unknown age" : `${status.ageDays} days`;
        throw new Error(`runner ${pin} superseded by ${status.supersededBy} (${age}; limit 21 days)`);
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : "lookup failed";
      throw new Error(`runner freshness blocked for ${imageRef} at ${source}: ${detail}. Check release data or select a newer image.`);
    }
  };
  return { imageRef, versionId, digest, pinnedRef, checkRunnerFreshness };
}

export function emptyLinuxReconcileState(): LinuxReconcileState {
  return { version: 1, planes: {} };
}

export function parseLinuxReconcileState(value: unknown): LinuxReconcileState {
  if (!value || typeof value !== "object") {
    throw new Error("reconcile state must be an object");
  }
  const candidate = value as { version?: unknown; planes?: unknown };
  if (candidate.version !== 1 || !candidate.planes || typeof candidate.planes !== "object") {
    throw new Error("reconcile state must have version 1 and a planes object");
  }
  return value as LinuxReconcileState;
}
