import crypto from "node:crypto";
import { normalizeRunnerVersion, type RunnerReleaseSummary } from "./runner-version.js";
import { emitRunnerTokenFetchDurationSeconds } from "./metrics.js";

export interface RunnerTokenRequest {
  method: "POST";
  url: string;
  headers: Record<string, string>;
}

export interface GitHubReleaseAsset {
  name: string;
  digest?: string;
}

export interface GitHubRelease {
  version: string;
  tagName: string;
  publishedAt?: string;
  htmlUrl?: string;
  assets: GitHubReleaseAsset[];
}

export interface GitHubRunnerGroup {
  id: number;
  name: string;
  visibility?: string;
  isDefault?: boolean;
  allowsPublicRepositories?: boolean;
}

export interface GitHubRunner {
  id: number;
  name: string;
  status: "online" | "offline" | string;
  busy?: boolean;
  runnerGroupId?: number;
  labels: string[];
}

export interface GitHubRepository {
  fullName: string;
}

export interface GitHubRunnerGroupRepository {
  id: number;
  fullName: string;
  private: boolean;
}

export interface GitHubWorkflowRun {
  id: number;
  jobsUrl: string;
}

export interface GitHubWorkflowJob {
  id: number;
  status: string;
  labels: string[];
  runnerGroupName?: string;
}

export interface GitHubContainerImageVersion {
  imageRef: string;
  digest?: string;
  owner: string;
  packageName: string;
  tag: string;
  versionId: number;
  updatedAt?: string;
  ownerType: "orgs" | "users";
}

export interface RunnerGroupExpectation {
  poolKey: string;
  organization: string;
  runnerGroup: string;
  allowsPublicRepositories?: boolean;
}

export interface FetchLikeResponse {
  ok: boolean;
  status: number;
  headers?: {
    get(name: string): string | null;
  };
  text(): Promise<string>;
}

export type FetchLike = (
  input: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    signal?: AbortSignal;
  }
) => Promise<FetchLikeResponse>;

export interface GitHubRequestPolicy {
  deadlineMs?: number;
  requestTimeoutMs?: number;
  maxAttempts?: number;
  retryDelayMs?: number;
  now?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
}

const RETRYABLE_GITHUB_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

export async function githubRequest(
  url: string,
  init: {
    method?: string;
    headers?: Record<string, string>;
  },
  fetchImpl: FetchLike = fetch as FetchLike,
  policy: GitHubRequestPolicy = {}
): Promise<FetchLikeResponse> {
  const now = policy.now ?? Date.now;
  const sleep = policy.sleep ?? defaultSleep;
  const method = init.method ?? "GET";
  const retrySafe = method === "GET" || method === "DELETE";
  const maxAttempts = retrySafe ? Math.max(1, policy.maxAttempts ?? 3) : 1;
  const requestTimeoutMs = Math.max(1, policy.requestTimeoutMs ?? 10_000);
  const retryDelayMs = Math.max(0, policy.retryDelayMs ?? 250);

  let responseRetryDelayMs = retryDelayMs;
  for (let attempt = 1; ; attempt += 1) {
    const remainingMs = policy.deadlineMs === undefined
      ? requestTimeoutMs
      : Math.min(requestTimeoutMs, policy.deadlineMs - now());
    if (remainingMs <= 0) {
      throw new Error(`GitHub API ${method} deadline exceeded for ${url}`);
    }

    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`GitHub API ${method} timed out after ${remainingMs}ms for ${url}`));
        controller.abort();
      }, remainingMs);
    });

    try {
      const response = await Promise.race([
        fetchImpl(url, { ...init, signal: controller.signal }),
        timeout
      ]);
      if (
        attempt >= maxAttempts ||
        !RETRYABLE_GITHUB_STATUSES.has(response.status)
      ) {
        return response;
      }
      responseRetryDelayMs = parseRetryAfterMs(response, now()) ?? retryDelayMs;
    } catch (error) {
      if (attempt >= maxAttempts) {
        throw error;
      }
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }

    const remainingAfterRequest = policy.deadlineMs === undefined
      ? Number.POSITIVE_INFINITY
      : policy.deadlineMs - now();
    if (remainingAfterRequest <= 0) {
      throw new Error(`GitHub API ${method} deadline exceeded for ${url}`);
    }
    await sleep(Math.min(responseRetryDelayMs, remainingAfterRequest));
    responseRetryDelayMs = retryDelayMs;
  }
}

function parseRetryAfterMs(
  response: FetchLikeResponse,
  nowMs: number
): number | undefined {
  const value = response.headers?.get("retry-after")?.trim();
  if (!value) {
    return undefined;
  }
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return seconds * 1000;
  }
  const dateMs = Date.parse(value);
  return Number.isFinite(dateMs) ? Math.max(0, dateMs - nowMs) : undefined;
}

export interface FetchRunnerTokenOptions {
  plane?: string;
}

export interface GitHubAuthInput {
  githubPat?: string;
  githubAppId?: string;
  githubAppInstallationId?: string;
  githubAppPrivateKey?: string;
  githubApiUrl?: string;
}

export interface GitHubInstallationToken {
  token: string;
  expiresAt: Date;
}

let cachedInstallationToken:
  | (GitHubInstallationToken & {
      appId: string;
      installationId: string;
      apiUrl: string;
    })
  | undefined;

export interface QueuedJobCountRequest {
  organization: string;
  runnerGroup: string;
  repositories: string[];
  labels?: string[];
}

export function buildGitHubApiHeaders(
  token?: string
): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "github-runner-fleet",
    "X-GitHub-Api-Version": "2022-11-28"
  };

  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  return headers;
}

export function hasGitHubAppAuth(input: GitHubAuthInput): boolean {
  return Boolean(
    input.githubAppId &&
      input.githubAppInstallationId &&
      input.githubAppPrivateKey
  );
}

export function hasGitHubAuth(input: GitHubAuthInput): boolean {
  return Boolean(input.githubPat || hasGitHubAppAuth(input));
}

export function describeGitHubAuth(input: GitHubAuthInput): "app" | "pat" | "missing" | "partial-app" {
  if (hasGitHubAppAuth(input)) {
    return "app";
  }
  if (input.githubPat) {
    return "pat";
  }
  if (
    input.githubAppId ||
    input.githubAppInstallationId ||
    input.githubAppPrivateKey
  ) {
    return "partial-app";
  }
  return "missing";
}

export function normalizeGitHubAppPrivateKey(privateKey: string): string {
  const trimmed = privateKey.trim();
  if (trimmed.includes("-----BEGIN")) {
    return trimmed.replace(/\\n/g, "\n");
  }

  const decoded = Buffer.from(trimmed, "base64").toString("utf8").trim();
  if (!decoded.includes("-----BEGIN")) {
    throw new Error("GITHUB_APP_PRIVATE_KEY must be a PEM key or base64-encoded PEM key");
  }
  return decoded.replace(/\\n/g, "\n");
}

export function buildGitHubAppJwt(input: {
  appId: string;
  privateKey: string;
  nowSeconds?: number;
}): string {
  const nowSeconds = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  const header = { alg: "RS256", typ: "JWT" };
  const payload = {
    iat: nowSeconds - 60,
    exp: nowSeconds + 9 * 60,
    iss: input.appId
  };
  const signingInput = `${base64UrlJson(header)}.${base64UrlJson(payload)}`;
  const signature = crypto
    .createSign("RSA-SHA256")
    .update(signingInput)
    .sign(normalizeGitHubAppPrivateKey(input.privateKey));

  return `${signingInput}.${base64Url(signature)}`;
}

export async function fetchGitHubAppInstallationToken(
  apiUrl: string,
  appId: string,
  installationId: string,
  privateKey: string,
  fetchImpl: FetchLike = fetch as FetchLike,
  now = new Date()
): Promise<GitHubInstallationToken> {
  const cached = cachedInstallationToken;
  if (
    cached &&
    cached.apiUrl === trimApiUrl(apiUrl) &&
    cached.appId === appId &&
    cached.installationId === installationId &&
    cached.expiresAt.getTime() - now.getTime() > 5 * 60 * 1000
  ) {
    return cached;
  }

  const jwt = buildGitHubAppJwt({
    appId,
    privateKey,
    nowSeconds: Math.floor(now.getTime() / 1000)
  });
  const response = await githubRequest(
    `${trimApiUrl(apiUrl)}/app/installations/${installationId}/access_tokens`,
    {
      method: "POST",
      headers: buildGitHubApiHeaders(jwt)
    },
    fetchImpl
  );
  const body = await response.text();
  if (!response.ok) {
    throw new Error(
      `GitHub App installation token request failed with ${response.status}: ${body}`
    );
  }

  const payload = JSON.parse(body) as { token?: string; expires_at?: string };
  if (!payload.token || !payload.expires_at) {
    throw new Error("GitHub App installation token response did not include token and expires_at");
  }

  cachedInstallationToken = {
    token: payload.token,
    expiresAt: new Date(payload.expires_at),
    appId,
    installationId,
    apiUrl: trimApiUrl(apiUrl)
  };
  return cachedInstallationToken;
}

export async function resolveGitHubAccessToken(
  input: GitHubAuthInput,
  fetchImpl: FetchLike = fetch as FetchLike
): Promise<string> {
  if (hasGitHubAppAuth(input)) {
    const installationToken = await fetchGitHubAppInstallationToken(
      input.githubApiUrl ?? "https://api.github.com",
      input.githubAppId!,
      input.githubAppInstallationId!,
      input.githubAppPrivateKey!,
      fetchImpl
    );
    return installationToken.token;
  }

  if (input.githubPat) {
    return input.githubPat;
  }

  throw new Error(
    "GitHub auth is not configured; set GITHUB_PAT or all GITHUB_APP_* variables"
  );
}

export function buildRegistrationTokenRequest(
  apiUrl: string,
  organization: string,
  token: string
): RunnerTokenRequest {
  return {
    method: "POST",
    url: `${trimApiUrl(apiUrl)}/orgs/${organization}/actions/runners/registration-token`,
    headers: buildGitHubApiHeaders(token)
  };
}

export function buildRemoveTokenRequest(
  apiUrl: string,
  organization: string,
  token: string
): RunnerTokenRequest {
  return {
    method: "POST",
    url: `${trimApiUrl(apiUrl)}/orgs/${organization}/actions/runners/remove-token`,
    headers: buildGitHubApiHeaders(token)
  };
}

export async function fetchRunnerToken(
  request: RunnerTokenRequest,
  fetchImpl: FetchLike = fetch as FetchLike,
  options: FetchRunnerTokenOptions = {}
): Promise<string> {
  const startedAt = Date.now();
  let response: FetchLikeResponse;

  try {
    response = await githubRequest(
      request.url,
      { method: request.method, headers: request.headers },
      fetchImpl
    );
  } finally {
    await emitRunnerTokenFetchDurationSeconds({
      plane: options.plane ?? "unknown",
      durationSeconds: (Date.now() - startedAt) / 1000
    });
  }

  const body = await response.text();
  if (!response.ok) {
    throw new Error(
      `GitHub token request failed with ${response.status}: ${body}`
    );
  }

  const payload = JSON.parse(body) as { token?: string };
  if (!payload.token) {
    throw new Error("GitHub token response did not include a token");
  }

  return payload.token;
}

export async function fetchRunnerReleases(
  apiUrl = "https://api.github.com",
  token?: string,
  fetchImpl: FetchLike = fetch as FetchLike,
  perPage = 50
): Promise<RunnerReleaseSummary[]> {
  const response = await githubRequest(
    `${trimApiUrl(apiUrl)}/repos/actions/runner/releases?per_page=${perPage}`,
    {
      method: "GET",
      headers: buildGitHubApiHeaders(token)
    },
    fetchImpl
  );
  const body = await response.text();
  if (!response.ok) {
    throw new Error(`GitHub runner releases lookup failed with ${response.status}: ${body}`);
  }
  const payload = JSON.parse(body) as unknown;
  if (!Array.isArray(payload)) {
    throw new Error("GitHub runner releases response was not a list");
  }
  return payload.flatMap((entry: Record<string, unknown>) =>
    typeof entry?.tag_name === "string"
      ? [
          {
            version: normalizeRunnerVersion(entry.tag_name),
            publishedAt: typeof entry.published_at === "string" ? entry.published_at : undefined,
            prerelease: entry.prerelease === true,
            draft: entry.draft === true
          }
        ]
      : []
  );
}

export async function fetchLatestRunnerRelease(
  apiUrl = "https://api.github.com",
  token?: string,
  fetchImpl: FetchLike = fetch as FetchLike
): Promise<GitHubRelease> {
  const response = await githubRequest(
    `${trimApiUrl(apiUrl)}/repos/actions/runner/releases/latest`,
    {
      method: "GET",
      headers: buildGitHubApiHeaders(token)
    },
    fetchImpl
  );

  const body = await response.text();
  if (!response.ok) {
    throw new Error(
      `GitHub runner release lookup failed with ${response.status}: ${body}`
    );
  }

  const payload = JSON.parse(body) as {
    tag_name?: string;
    published_at?: string;
    html_url?: string;
    assets?: Array<{ name?: unknown; digest?: unknown }>;
  };

  if (!payload.tag_name) {
    throw new Error("GitHub release response did not include tag_name");
  }

  return {
    version: normalizeRunnerVersion(payload.tag_name),
    tagName: payload.tag_name,
    publishedAt: payload.published_at,
    htmlUrl: payload.html_url,
    assets: parseReleaseAssets(payload.assets)
  };
}

function parseReleaseAssets(
  assets: Array<{ name?: unknown; digest?: unknown }> | undefined
): GitHubReleaseAsset[] {
  return (assets ?? []).flatMap((asset) =>
    typeof asset.name === "string"
      ? [{ name: asset.name, digest: typeof asset.digest === "string" ? asset.digest : undefined }]
      : []
  );
}

export async function fetchOrganizationRunnerGroups(
  apiUrl: string,
  organization: string,
  token: string,
  fetchImpl: FetchLike = fetch as FetchLike,
  policy: GitHubRequestPolicy = {}
): Promise<GitHubRunnerGroup[]> {
  const groups: GitHubRunnerGroup[] = [];

  for (let page = 1; ; page += 1) {
    const response = await githubRequest(
      `${trimApiUrl(apiUrl)}/orgs/${organization}/actions/runner-groups?per_page=100&page=${page}`,
      {
        method: "GET",
        headers: buildGitHubApiHeaders(token)
      },
      fetchImpl,
      policy
    );

    const body = await response.text();
    if (!response.ok) {
      throw new Error(
        `GitHub runner group lookup failed for ${organization} with ${response.status}: ${body}`
      );
    }

    const payload = JSON.parse(body) as {
      runner_groups?: Array<{
        id?: number;
        name?: string;
        visibility?: string;
        default?: boolean;
        allows_public_repositories?: boolean;
      }>;
    };

    if (!Array.isArray(payload.runner_groups)) {
      throw new Error(
        `GitHub runner group response for ${organization} did not include runner_groups`
      );
    }

    groups.push(
      ...payload.runner_groups.map((group) => {
        if (typeof group.id !== "number" || !group.name) {
          throw new Error(
            `GitHub runner group response for ${organization} included an invalid group entry`
          );
        }

        return {
          id: group.id,
          name: group.name,
          visibility: group.visibility,
          isDefault: group.default,
          ...(typeof group.allows_public_repositories === "boolean"
            ? {
                allowsPublicRepositories:
                  group.allows_public_repositories
              }
            : {})
        };
      })
    );

    if (payload.runner_groups.length < 100) {
      return groups;
    }
  }
}

export async function fetchOrganizationRunners(
  apiUrl: string,
  organization: string,
  token: string,
  fetchImpl: FetchLike = fetch as FetchLike,
  policy: GitHubRequestPolicy = {}
): Promise<GitHubRunner[]> {
  const runners: GitHubRunner[] = [];

  for (let page = 1; ; page += 1) {
    const response = await githubRequest(
      `${trimApiUrl(apiUrl)}/orgs/${organization}/actions/runners?per_page=100&page=${page}`,
      {
        method: "GET",
        headers: buildGitHubApiHeaders(token)
      },
      fetchImpl,
      policy
    );

    const body = await response.text();
    if (!response.ok) {
      throw new Error(
        `GitHub runner lookup failed for ${organization} with ${response.status}: ${body}`
      );
    }

    const payload = JSON.parse(body) as {
      runners?: Array<{
        id?: number;
        name?: string;
        status?: string;
        busy?: boolean;
        runner_group_id?: number;
        labels?: Array<{ name?: string }>;
      }>;
    };

    if (!Array.isArray(payload.runners)) {
      throw new Error(
        `GitHub runner response for ${organization} did not include runners`
      );
    }

    runners.push(
      ...payload.runners.map((runner) => {
        if (typeof runner.id !== "number" || !runner.name || !runner.status) {
          throw new Error(
            `GitHub runner response for ${organization} included an invalid runner entry`
          );
        }

        return {
          id: runner.id,
          name: runner.name,
          status: runner.status,
          busy: runner.busy,
          runnerGroupId: runner.runner_group_id,
          labels: Array.isArray(runner.labels)
            ? runner.labels
                .map((label) => label.name)
                .filter((name): name is string => typeof name === "string")
            : []
        };
      })
    );

    if (payload.runners.length < 100) {
      return runners;
    }
  }
}

export async function fetchOrganizationRunnerGroupRunners(
  apiUrl: string,
  organization: string,
  runnerGroupId: number,
  token: string,
  fetchImpl: FetchLike = fetch as FetchLike,
  policy: GitHubRequestPolicy = {}
): Promise<GitHubRunner[]> {
  const runners: GitHubRunner[] = [];

  for (let page = 1; ; page += 1) {
    const response = await githubRequest(
      `${trimApiUrl(apiUrl)}/orgs/${organization}/actions/runner-groups/${runnerGroupId}/runners?per_page=100&page=${page}`,
      {
        method: "GET",
        headers: buildGitHubApiHeaders(token)
      },
      fetchImpl,
      policy
    );

    const body = await response.text();
    if (!response.ok) {
      throw new Error(
        `GitHub runner group runner lookup failed for ${organization}/${runnerGroupId} with ${response.status}: ${body}`
      );
    }

    const payload = JSON.parse(body) as {
      runners?: Array<{
        id?: number;
        name?: string;
        status?: string;
        busy?: boolean;
        runner_group_id?: number;
        labels?: Array<{ name?: string }>;
      }>;
    };

    if (!Array.isArray(payload.runners)) {
      throw new Error(
        `GitHub runner group runner response for ${organization}/${runnerGroupId} did not include runners`
      );
    }

    runners.push(
      ...payload.runners.map((runner) => {
        if (typeof runner.id !== "number" || !runner.name || !runner.status) {
          throw new Error(
            `GitHub runner group runner response for ${organization}/${runnerGroupId} included an invalid runner entry`
          );
        }

        return {
          id: runner.id,
          name: runner.name,
          status: runner.status,
          busy: runner.busy,
          runnerGroupId: runner.runner_group_id ?? runnerGroupId,
          labels: Array.isArray(runner.labels)
            ? runner.labels
                .map((label) => label.name)
                .filter((name): name is string => typeof name === "string")
            : []
        };
      })
    );

    if (payload.runners.length < 100) {
      return runners;
    }
  }
}

export async function fetchOrganizationRunnerGroupRepositories(
  apiUrl: string,
  organization: string,
  runnerGroupId: number,
  token: string,
  fetchImpl: FetchLike = fetch as FetchLike,
  policy: GitHubRequestPolicy = {}
): Promise<GitHubRunnerGroupRepository[]> {
  const repositories: GitHubRunnerGroupRepository[] = [];

  for (let page = 1; ; page += 1) {
    const response = await githubRequest(
      `${trimApiUrl(apiUrl)}/orgs/${organization}/actions/runner-groups/${runnerGroupId}/repositories?per_page=100&page=${page}`,
      {
        method: "GET",
        headers: buildGitHubApiHeaders(token)
      },
      fetchImpl,
      policy
    );

    const body = await response.text();
    if (!response.ok) {
      throw new Error(
        `GitHub runner group repository lookup failed for ${organization}/${runnerGroupId} with ${response.status}: ${body}`
      );
    }

    const payload = JSON.parse(body) as {
      repositories?: Array<{
        id?: number;
        full_name?: string;
        private?: boolean;
      }>;
    };

    if (!Array.isArray(payload.repositories)) {
      throw new Error(
        `GitHub runner group repository response for ${organization}/${runnerGroupId} did not include repositories`
      );
    }

    repositories.push(
      ...payload.repositories.map((repository) => {
        if (
          typeof repository.id !== "number" ||
          !repository.full_name ||
          typeof repository.private !== "boolean"
        ) {
          throw new Error(
            `GitHub runner group repository response for ${organization}/${runnerGroupId} included an invalid repository entry`
          );
        }
        return {
          id: repository.id,
          fullName: repository.full_name,
          private: repository.private
        };
      })
    );

    if (payload.repositories.length < 100) {
      return repositories;
    }
  }
}

export async function addRepositoryToRunnerGroup(
  apiUrl: string,
  organization: string,
  runnerGroupId: number,
  repository: string,
  token: string,
  fetchImpl: FetchLike = fetch as FetchLike,
  policy: GitHubRequestPolicy = {}
): Promise<GitHubRunnerGroupRepository> {
  const repositoryResponse = await githubRequest(
    `${trimApiUrl(apiUrl)}/repos/${repository}`,
    {
      method: "GET",
      headers: buildGitHubApiHeaders(token)
    },
    fetchImpl,
    policy
  );
  const repositoryBody = await repositoryResponse.text();
  if (!repositoryResponse.ok) {
    throw new Error(
      `GitHub repository lookup failed for ${repository} with ${repositoryResponse.status}: ${repositoryBody}`
    );
  }

  const payload = JSON.parse(repositoryBody) as {
    id?: number;
    full_name?: string;
    private?: boolean;
  };
  if (
    typeof payload.id !== "number" ||
    !payload.full_name ||
    typeof payload.private !== "boolean"
  ) {
    throw new Error(`GitHub repository response for ${repository} was invalid`);
  }
  if (payload.full_name.toLowerCase() !== repository.toLowerCase()) {
    throw new Error(
      `configured repository ${repository} resolves to ${payload.full_name}; update the runner-group configuration to the canonical repository name`
    );
  }

  const addResponse = await githubRequest(
    `${trimApiUrl(apiUrl)}/orgs/${organization}/actions/runner-groups/${runnerGroupId}/repositories/${payload.id}`,
    {
      method: "PUT",
      headers: buildGitHubApiHeaders(token)
    },
    fetchImpl,
    policy
  );
  const addBody = await addResponse.text();
  if (!addResponse.ok) {
    throw new Error(
      `GitHub runner group repository add failed for ${organization}/${runnerGroupId}/${payload.full_name} with ${addResponse.status}: ${addBody}`
    );
  }

  return {
    id: payload.id,
    fullName: payload.full_name,
    private: payload.private
  };
}

export async function deleteOrganizationRunner(
  apiUrl: string,
  organization: string,
  token: string,
  runnerId: number,
  fetchImpl: FetchLike = fetch as FetchLike,
  policy: GitHubRequestPolicy = {}
): Promise<boolean> {
  const response = await githubRequest(
    `${trimApiUrl(apiUrl)}/orgs/${organization}/actions/runners/${runnerId}`,
    {
      method: "DELETE",
      headers: buildGitHubApiHeaders(token)
    },
    fetchImpl,
    policy
  );

  const body = await response.text();
  if (response.status === 404) {
    return false;
  }

  if (!response.ok) {
    throw new Error(
      `GitHub runner deletion failed for ${organization}/${runnerId} with ${response.status}: ${body}`
    );
  }

  return true;
}

export async function fetchOrganizationRepositories(
  apiUrl: string,
  organization: string,
  token: string,
  fetchImpl: FetchLike = fetch as FetchLike
): Promise<GitHubRepository[]> {
  const repositories: GitHubRepository[] = [];

  for (let page = 1; ; page += 1) {
    const response = await fetchImpl(
      `${trimApiUrl(apiUrl)}/orgs/${organization}/repos?type=all&per_page=100&page=${page}`,
      {
        method: "GET",
        headers: buildGitHubApiHeaders(token)
      }
    );

    const body = await response.text();
    if (!response.ok) {
      throw new Error(
        `GitHub repository lookup failed for ${organization} with ${response.status}: ${body}`
      );
    }

    const payload = JSON.parse(body) as Array<{ full_name?: string }>;
    if (!Array.isArray(payload)) {
      throw new Error(
        `GitHub repository response for ${organization} did not return an array`
      );
    }

    repositories.push(
      ...payload.map((repository) => {
        if (!repository.full_name) {
          throw new Error(
            `GitHub repository response for ${organization} included an invalid repository entry`
          );
        }

        return { fullName: repository.full_name };
      })
    );

    if (payload.length < 100) {
      return repositories;
    }
  }
}

export async function fetchQueuedWorkflowRuns(
  apiUrl: string,
  repository: string,
  token: string,
  fetchImpl: FetchLike = fetch as FetchLike,
  status: "queued" | "in_progress" = "queued"
): Promise<GitHubWorkflowRun[]> {
  const runs: GitHubWorkflowRun[] = [];

  for (let page = 1; ; page += 1) {
    const response = await fetchImpl(
      `${trimApiUrl(apiUrl)}/repos/${repository}/actions/runs?status=${status}&per_page=100&page=${page}`,
      {
        method: "GET",
        headers: buildGitHubApiHeaders(token)
      }
    );

    const body = await response.text();
    if (!response.ok) {
      throw new Error(
        `GitHub ${status} workflow run lookup failed for ${repository} with ${response.status}: ${body}`
      );
    }

    const payload = JSON.parse(body) as {
      workflow_runs?: Array<{ id?: number; jobs_url?: string }>;
    };
    if (!Array.isArray(payload.workflow_runs)) {
      throw new Error(
        `GitHub workflow run response for ${repository} did not include workflow_runs`
      );
    }

    runs.push(
      ...payload.workflow_runs.map((run) => {
        if (typeof run.id !== "number" || !run.jobs_url) {
          throw new Error(
            `GitHub workflow run response for ${repository} included an invalid run entry`
          );
        }

        return { id: run.id, jobsUrl: run.jobs_url };
      })
    );

    if (payload.workflow_runs.length < 100) {
      return runs;
    }
  }
}

export async function fetchWorkflowRunJobs(
  jobsUrl: string,
  token: string,
  fetchImpl: FetchLike = fetch as FetchLike
): Promise<GitHubWorkflowJob[]> {
  const jobs: GitHubWorkflowJob[] = [];

  for (let page = 1; ; page += 1) {
    const separator = jobsUrl.includes("?") ? "&" : "?";
    const response = await fetchImpl(
      `${jobsUrl}${separator}per_page=100&page=${page}`,
      {
        method: "GET",
        headers: buildGitHubApiHeaders(token)
      }
    );

    const body = await response.text();
    if (!response.ok) {
      throw new Error(
        `GitHub workflow job lookup failed with ${response.status}: ${body}`
      );
    }

    const payload = JSON.parse(body) as {
      jobs?: Array<{
        id?: number;
        status?: string;
        labels?: string[];
        runner_group_name?: string;
      }>;
    };
    if (!Array.isArray(payload.jobs)) {
      throw new Error("GitHub workflow job response did not include jobs");
    }

    jobs.push(
      ...payload.jobs.map((job) => {
        if (typeof job.id !== "number" || !job.status) {
          throw new Error("GitHub workflow job response included an invalid job entry");
        }

        return {
          id: job.id,
          status: job.status,
          labels: Array.isArray(job.labels)
            ? job.labels.filter((label): label is string => typeof label === "string")
            : [],
          runnerGroupName: job.runner_group_name
        };
      })
    );

    if (payload.jobs.length < 100) {
      return jobs;
    }
  }
}

export async function getQueuedJobCount(
  apiUrl: string,
  token: string,
  request: QueuedJobCountRequest,
  fetchImpl: FetchLike = fetch as FetchLike
): Promise<number> {
  const repositories =
    request.repositories.length > 0
      ? request.repositories
      : (
          await fetchOrganizationRepositories(
            apiUrl,
            request.organization,
            token,
            fetchImpl
          )
        ).map((repository) => repository.fullName);

  let count = 0;
  for (const repository of repositories) {
    const runs = [
      ...(await fetchQueuedWorkflowRuns(
        apiUrl,
        repository,
        token,
        fetchImpl,
        "queued"
      )),
      ...(await fetchQueuedWorkflowRuns(
        apiUrl,
        repository,
        token,
        fetchImpl,
        "in_progress"
      ))
    ];
    for (const run of runs) {
      const jobs = await fetchWorkflowRunJobs(run.jobsUrl, token, fetchImpl);
      count += jobs.filter((job) => isQueuedForRunnerGroup(job, request)).length;
    }
  }

  return count;
}

export async function verifyRunnerGroups(
  apiUrl: string,
  token: string,
  expectations: RunnerGroupExpectation[],
  fetchImpl: FetchLike = fetch as FetchLike
): Promise<
  Array<{
    poolKey: string;
    organization: string;
    runnerGroup: string;
    visibility?: string;
    isDefault?: boolean;
  }>
> {
  const groupsByOrganization = new Map<string, GitHubRunnerGroup[]>();

  for (const expectation of expectations) {
    if (!groupsByOrganization.has(expectation.organization)) {
      groupsByOrganization.set(
        expectation.organization,
        await fetchOrganizationRunnerGroups(
          apiUrl,
          expectation.organization,
          token,
          fetchImpl
        )
      );
    }
  }

  return expectations.map((expectation) => {
    const groups = groupsByOrganization.get(expectation.organization) ?? [];
    const match = groups.find((group) => group.name === expectation.runnerGroup);

    if (!match) {
      const available = groups.map((group) => group.name).sort().join(", ") || "none";
      throw new Error(
        `pool ${expectation.poolKey} expects runner group ${expectation.runnerGroup} in organization ${expectation.organization}, but GitHub returned: ${available}`
      );
    }

    if (
      expectation.allowsPublicRepositories !== undefined &&
      match.allowsPublicRepositories !== expectation.allowsPublicRepositories
    ) {
      throw new Error(
        `pool ${expectation.poolKey} requires runner group ${match.name} in ${expectation.organization} ` +
        `to have allows_public_repositories=${expectation.allowsPublicRepositories}, ` +
        `but GitHub reported ${match.allowsPublicRepositories ?? "an unknown value"}`
      );
    }

    return {
      poolKey: expectation.poolKey,
      organization: expectation.organization,
      runnerGroup: match.name,
      visibility: match.visibility,
      isDefault: match.isDefault
    };
  });
}

export async function verifyContainerImageTag(
  apiUrl: string,
  token: string,
  imageRef: string,
  fetchImpl: FetchLike = fetch as FetchLike
): Promise<GitHubContainerImageVersion> {
  const parsed = parseGhcrImageRef(imageRef);
  const attemptedScopes: Array<"orgs" | "users"> = ["orgs", "users"];
  const seenTags = new Set<string>();

  for (const ownerType of attemptedScopes) {
    let sawPackage = false;

    for (let page = 1; page <= 10; page += 1) {
      const response = await githubRequest(
        `${trimApiUrl(apiUrl)}/${ownerType}/${parsed.owner}/packages/container/${encodeURIComponent(
          parsed.packageName
        )}/versions?per_page=100&page=${page}`,
        {
          method: "GET",
          headers: buildGitHubApiHeaders(token)
        },
        fetchImpl
      );

      const body = await response.text();
      if (response.status === 404) {
        break;
      }

      if (!response.ok) {
        throw new Error(
          `GitHub container package lookup failed for ${imageRef} with ${response.status}: ${body}`
        );
      }

      sawPackage = true;
      const versions = parseContainerPackageVersions(body, imageRef);
      if (versions.length === 0) {
        break;
      }

      for (const version of versions) {
        for (const versionTag of version.tags) {
          seenTags.add(versionTag);
        }

        if (version.tags.includes(parsed.tag)) {
          return {
            imageRef,
            owner: parsed.owner,
            packageName: parsed.packageName,
            tag: parsed.tag,
            versionId: version.id,
            digest: version.digest,
            updatedAt: version.updatedAt,
            ownerType
          };
        }
      }
    }

    if (sawPackage) {
      const availableTags = [...seenTags].sort().join(", ") || "none";
      throw new Error(
        `GitHub container package ${parsed.owner}/${parsed.packageName} does not include tag ${parsed.tag}; available tags: ${availableTags}`
      );
    }
  }

  throw new Error(
    `GitHub container package ${parsed.owner}/${parsed.packageName} was not found for ${imageRef}`
  );
}

function trimApiUrl(value: string): string {
  return value.replace(/\/+$/, "");
}

function base64UrlJson(value: unknown): string {
  return base64Url(Buffer.from(JSON.stringify(value), "utf8"));
}

function base64Url(value: Buffer): string {
  return value
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

function isQueuedForRunnerGroup(
  job: GitHubWorkflowJob,
  request: QueuedJobCountRequest
): boolean {
  if (job.status !== "queued") {
    return false;
  }

  if (job.runnerGroupName === request.runnerGroup) {
    return true;
  }

  if (job.runnerGroupName) {
    return false;
  }

  const expectedLabels = request.labels ?? [];
  return (
    expectedLabels.length > 0 &&
    expectedLabels.every((label) => job.labels.includes(label))
  );
}

function parseGhcrImageRef(
  imageRef: string
): { owner: string; packageName: string; tag: string } {
  const match = imageRef.match(/^ghcr\.io\/([^/]+)\/(.+):([^:@/]+)$/);

  if (!match) {
    throw new Error(
      `image reference ${imageRef} must match ghcr.io/<owner>/<package>:<tag>`
    );
  }

  const [, owner, packageName, tag] = match;
  return { owner, packageName, tag };
}

function parseContainerPackageVersions(
  body: string,
  imageRef: string
): Array<{ id: number; digest?: string; updatedAt?: string; tags: string[] }> {
  const payload = JSON.parse(body) as Array<{
    id?: number;
    name?: string;
    updated_at?: string;
    metadata?: {
      container?: {
        tags?: string[];
      };
    };
  }>;

  if (!Array.isArray(payload)) {
    throw new Error(
      `GitHub container package response for ${imageRef} did not return an array`
    );
  }

  return payload.map((version) => {
    if (typeof version.id !== "number") {
      throw new Error(
        `GitHub container package response for ${imageRef} included an invalid version entry`
      );
    }

    return {
      id: version.id,
      digest: typeof version.name === "string" && /^sha256:[a-f0-9]{64}$/.test(version.name)
        ? version.name
        : undefined,
      updatedAt: version.updated_at,
      tags: Array.isArray(version.metadata?.container?.tags)
        ? version.metadata.container.tags.filter(
            (tag): tag is string => typeof tag === "string"
          )
        : []
    };
  });
}

function defaultSleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
