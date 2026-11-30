import type { ActionTool } from "../actions/tooling.ts";
import { GitHubReadTool, type GitHubReadConfig } from "../actions/github.ts";
import {
  createGitHubIssueWriteTools,
  type GitHubIssueWriteConfig,
} from "../actions/github-issue.ts";
import { parsePluginManifest, type PluginManifest } from "./manifest.ts";
import type { BuiltinPlugin, PluginConnection } from "./types.ts";

const GITHUB_MANIFEST = parsePluginManifest({
  id: "github",
  name: "GitHub",
  version: "0.1.0",
  apiVersion: "1",
  trust: "builtin",
  entrypoint: "builtin:github-read",
  exports: {
    tools: ["github.read"],
    skills: [],
  },
  capabilities: [
    {
      name: "github.read",
      resource: "github",
      readOnly: true,
      replayPolicy: "verify",
      timeoutMs: 10_000,
      permissions: ["repository.read"],
      operations: [
        "repo",
        "commits",
        "issues",
        "pulls",
        "pull",
        "ref",
        "tree",
        "file",
        "issue",
        "pull_files",
        "checks",
      ],
      guidance:
        "GitHub receipts contain the API fields under previous action results. " +
        "For every issue/PR/commit field you state, add a githubClaim: " +
        '{"githubClaims":[{"kind":"github_item","repo":"owner/name","operation":"issues",' +
        '"item":"123","field":"state","value":"open"}]}. ' +
        "For typed file/tree/pull_files/checks facts, add kind=github_typed with " +
        "projectKey, operation, revision (commit or observed PR head SHA), target " +
        "(path, filename or check name), field and value. " +
        "Claims are checked against the matching receipt; omit unverifiable free text. " +
        "In report evidence use kind=github and cite only a receipt's source or item url " +
        "(a successful issues/pulls/commits read also backs the repository listing page); " +
        "any unbacked URL makes the report unverifiable. " +
        "Completion criteria set requireStructuredClaims: a ready report with zero githubClaims is rejected. " +
        "Add one claim per stated GitHub fact (issue/PR state, merged, file exists at a revision, check conclusion) " +
        "using the exact item, revision and value from the receipt. Keep the receipt's JSON type: booleans stay true/false, not strings. " +
        'Example args: {"operation":"ref","projectKey":"<key>","ref":"heads/main"} (ref is a string); ' +
        '{"operation":"issues","projectKey":"<key>","limit":20} (pulls uses the same fields). ' +
        "For bound tasks, use the mandated projectKey; the host resolves its repo. Unbound lists require repo=owner/name. " +
        "Typed ref/tree/file/issue/pull_files/checks require projectKey. Use sha/path for file, sha/recursive for tree, " +
        "sha for checks and number for issue/pull_files; limit is 1..20.",
      description: "Read-only GitHub repository, issue, pull request and commit metadata.",
    },
  ],
  auth: ["pat", "oauth"],
  permissions: ["repository.read"],
  defaultPolicy: "enabled",
  config: {
    allowedReposEnv: "GITHUB_ALLOWED_REPOS",
    tokenEnv: "GITHUB_TOKEN",
  },
  description:
    "Builtin read-only integration. Connects through the existing PAT/OAuth credential path.",
});

const WRITE_CAPABILITIES = [
  {
    name: "github.issue.create",
    resource: "github",
    readOnly: false,
    replayPolicy: "verify" as const,
    timeoutMs: 15_000,
    permissions: ["repository.read", "issues.write"],
    operations: ["create"],
    guidance:
      "Typed issue creation. Requires an explicit owner-approved draft, immutable repositoryId, write credential ref/version, payloadHash and idempotencyKey.",
    description: "Create a GitHub issue after approval.",
  },
  {
    name: "github.issue.update",
    resource: "github",
    readOnly: false,
    replayPolicy: "verify" as const,
    timeoutMs: 15_000,
    permissions: ["repository.read", "issues.write"],
    operations: ["update"],
    guidance:
      "Typed issue update. Re-reads the issue before writing; a changed beforeHash pauses for re-approval.",
    description: "Update a GitHub issue after approval.",
  },
  {
    name: "github.issue.comment",
    resource: "github",
    readOnly: false,
    replayPolicy: "verify" as const,
    timeoutMs: 15_000,
    permissions: ["repository.read", "issues.write"],
    operations: ["comment"],
    guidance:
      "Typed issue comment. Uses a hidden operation marker and read-after-write verification.",
    description: "Comment on a GitHub issue after approval.",
  },
];

/**
 * Wrap the already-verified GitHubReadTool. The plugin is enabled only when
 * the host can actually supply a token and an explicit repository allow list;
 * credentials stay behind tokenProvider and never enter the manifest.
 *
 * Write tools are exported only when the host supplies a separate write
 * credential ref and allow list. They never inherit read-token permissions.
 */
export function createGithubPlugin(
  config?: GitHubReadConfig,
  writeConfig?: GitHubIssueWriteConfig,
  connectionProvider?: () =>
    | PluginConnection
    | undefined
    | Promise<PluginConnection | undefined>,
): BuiltinPlugin {
  const allowedRepos = config?.allowedRepos ?? [];
  const hasCredential =
    config?.tokenProvider !== undefined ||
    (config?.token !== undefined && config.token.trim().length > 0);
  const configured = config !== undefined && hasCredential && allowedRepos.length > 0;
  const manifest: PluginManifest = parsePluginManifest({
    ...GITHUB_MANIFEST,
    exports: {
      tools: [
        "github.read",
        ...(writeConfig === undefined
          ? []
          : ["github.issue.create", "github.issue.update", "github.issue.comment"]),
      ],
      skills: [],
    },
    capabilities: [
      ...GITHUB_MANIFEST.capabilities,
      ...(writeConfig === undefined ? [] : WRITE_CAPABILITIES),
    ],
    permissions: [
      "repository.read",
      ...(writeConfig === undefined ? [] : ["issues.write"]),
    ],
  });

  return {
    manifest,
    configured,
    createTools(): ActionTool[] {
      if (!configured || config === undefined) {
        throw new Error("GitHub plugin is not configured");
      }
      return [
        new GitHubReadTool(config),
        ...(writeConfig === undefined
          ? []
          : createGitHubIssueWriteTools(writeConfig)),
      ];
    },
    async connection(): Promise<PluginConnection> {
      if (allowedRepos.length === 0) {
        return { status: "unconfigured", detail: "no allowed repositories" };
      }
      if (connectionProvider !== undefined) {
        try {
          const provided = await connectionProvider();
          if (provided !== undefined) {
            return provided;
          }
        } catch {
          return { status: "error", detail: "connection status unavailable" };
        }
      }
      if (!hasCredential || config === undefined) {
        return { status: "unconfigured", detail: "no PAT or OAuth connection" };
      }
      try {
        const token =
          config.tokenProvider === undefined
            ? config.token
            : await config.tokenProvider();
        if (token === undefined || token.trim().length === 0) {
          return { status: "unconfigured", detail: "connection is not logged in" };
        }
        return {
          status: "connected",
          scopes: ["repository.read"],
          detail: `${allowedRepos.length} allowed repository(s)`,
        };
      } catch {
        return { status: "error", detail: "credential lookup failed" };
      }
    },
  };
}

export const GITHUB_PLUGIN_ID = "github";
