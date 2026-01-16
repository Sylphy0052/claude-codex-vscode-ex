import * as fs from "fs/promises";
import * as path from "path";
import { randomUUID } from "crypto";
import { GitAdapter, GitSnapshot } from "./gitAdapter";
import { TriggerMatch } from "./triggerDetector";

export type HandoffInput = {
  workspaceRoot: string;
  handoffDir: string;
  maxDiffBytes: number;
  trigger: TriggerMatch;
  allowlist: string[];
  dirtyTree: boolean;
  stashMessage: string | null;
};

export type HandoffResult = {
  filePath: string;
  snapshot: GitSnapshot;
};

export class HandoffBuilder {
  private readonly git: GitAdapter;

  constructor(git: GitAdapter) {
    this.git = git;
  }

  async build(input: HandoffInput): Promise<HandoffResult> {
    const snapshot = await this.git.snapshot(input.maxDiffBytes);
    const id = randomUUID().split("-")[0];
    const timestamp = formatTimestamp(new Date());
    const dirPath = path.isAbsolute(input.handoffDir)
      ? input.handoffDir
      : path.join(input.workspaceRoot, input.handoffDir);
    await fs.mkdir(dirPath, { recursive: true });
    const filePath = path.join(dirPath, `${timestamp}_${id}.md`);
    const doc = await this.composeDoc(input, snapshot);
    await fs.writeFile(filePath, doc, "utf8");
    return { filePath, snapshot };
  }

  private async composeDoc(input: HandoffInput, snapshot: GitSnapshot): Promise<string> {
    const repoFiles = await listFilesSafe(path.join(input.workspaceRoot, "ccco-extension"));
    const relevantFiles = repoFiles.filter((file) => file.endsWith(".ts") || file.endsWith(".json"));
    const entryPoint = await readEntryPoint(input.workspaceRoot);
    const stateFiles = relevantFiles.filter((file) => /state|log/i.test(file));
    const pkgInfo = await readPackageInfo(input.workspaceRoot);
    const lockfiles = await detectLockfiles(input.workspaceRoot);

    return [
      "# CCCO Handoff",
      "",
      "## 1. Title / Timestamp",
      `Timestamp: ${new Date().toISOString()}`,
      "",
      "## 2. Trigger Intent",
      "Trigger context (raw, last N lines):",
      "```",
      input.trigger.rawText,
      "```",
      `Normalized: ${input.trigger.normalizedText}`,
      "",
      "## 3. Objective / Scope",
      "Trigger indicates Codex collaboration and immediate implementation.",
      "",
      "## 4. Constraints / Safety Rules",
      `- Auto-stash on dirty tree: ${input.dirtyTree && input.stashMessage ? "performed" : "not needed"}`,
      `- Allowlist: ${input.allowlist.join(", ")}`,
      "- SendText must be single payload",
      "",
      "## 5. Repo Snapshot",
      `- Workspace root: ${input.workspaceRoot}`,
      `- Branch: ${snapshot.branch}`,
      `- HEAD: ${snapshot.headSha}`,
      `- Dirty tree: ${input.dirtyTree}`,
      `- Stash: ${input.stashMessage ?? "none"}`,
      "",
      "Git status --porcelain:",
      "```",
      snapshot.statusPorcelain || "(clean)",
      "```",
      "",
      "Git diff --name-only:",
      "```",
      snapshot.diffNameOnly || "(none)",
      "```",
      "",
      "Git diff --stat:",
      "```",
      snapshot.diffStat || "(none)",
      "```",
      "",
      "Git diff body:",
      "```",
      snapshot.diffBody || "(none)",
      "```",
      "",
      "## 6. Relevant Files",
      `- Entry point: ${entryPoint || "unknown"}`,
      "- Key files (ccco-extension/**):",
      ...formatList(relevantFiles.slice(0, 200)),
      stateFiles.length > 0 ? `- State/log related: ${stateFiles.join(", ")}` : "- State/log related: (none)",
      "",
      "## 7. Diff Summary",
      snapshot.diffStat || "(none)",
      "",
      "## 8. Runbook",
      `- Build: ${pkgInfo.build ?? "(not specified)"}`,
      `- Test: ${pkgInfo.test ?? "(not specified)"}`,
      `- Lint: ${pkgInfo.lint ?? "(not specified)"}`,
      `- Lockfile: ${lockfiles.join(", ") || "(none)"}`,
      "",
      "## 9. Acceptance Criteria",
      "- Trigger detection across multiple lines",
      "- Dirty tree auto-stash + pop after implementation",
      "- Handoff doc created with max info",
      "- Codex terminal receives single sendText payload",
      "- handoff.log is SSOT",
      "- Extension host avoids fatal errors",
      "",
      "## 10. Risks & Notes",
      "- Allowlist violations must rollback and log error",
      "- Trigger source is terminal output (may include echoed input)",
      ""
    ].join("\n");
  }
}

function formatTimestamp(date: Date): string {
  const pad = (value: number): string => value.toString().padStart(2, "0");
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
  ].join("") + "_" + [pad(date.getHours()), pad(date.getMinutes()), pad(date.getSeconds())].join("");
}

async function listFilesSafe(root: string): Promise<string[]> {
  try {
    const entries = await listFilesRecursive(root, root);
    return entries;
  } catch {
    return [];
  }
}

async function listFilesRecursive(root: string, current: string): Promise<string[]> {
  const entries = await fs.readdir(current, { withFileTypes: true });
  const results: string[] = [];
  for (const entry of entries) {
    const fullPath = path.join(current, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await listFilesRecursive(root, fullPath)));
    } else {
      results.push(path.relative(root, fullPath));
    }
  }
  return results;
}

async function readEntryPoint(workspaceRoot: string): Promise<string | null> {
  try {
    const pkgPath = path.join(workspaceRoot, "ccco-extension", "package.json");
    const pkg = JSON.parse(await fs.readFile(pkgPath, "utf8")) as { main?: string };
    return pkg.main ?? null;
  } catch {
    return null;
  }
}

async function readPackageInfo(workspaceRoot: string): Promise<{ build?: string; test?: string; lint?: string }> {
  try {
    const pkgPath = path.join(workspaceRoot, "ccco-extension", "package.json");
    const pkg = JSON.parse(await fs.readFile(pkgPath, "utf8")) as { scripts?: Record<string, string> };
    return {
      build: pkg.scripts?.build,
      test: pkg.scripts?.test,
      lint: pkg.scripts?.lint,
    };
  } catch {
    return {};
  }
}

async function detectLockfiles(workspaceRoot: string): Promise<string[]> {
  const candidates = ["package-lock.json", "yarn.lock", "pnpm-lock.yaml", "poetry.lock"];
  const found: string[] = [];
  for (const name of candidates) {
    try {
      await fs.access(path.join(workspaceRoot, name));
      found.push(name);
    } catch {
      // ignore
    }
  }
  return found;
}

function formatList(items: string[]): string[] {
  if (items.length === 0) {
    return ["- (none)"];
  }
  return items.map((item) => `- ${item}`);
}
