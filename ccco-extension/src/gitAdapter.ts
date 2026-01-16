import { exec } from "child_process";
import { promisify } from "util";

const execAsync = promisify(exec);

export type GitSnapshot = {
  branch: string;
  headSha: string;
  statusPorcelain: string;
  diffNameOnly: string;
  diffStat: string;
  diffBody: string;
};

export class GitAdapter {
  private readonly workspaceRoot: string;

  constructor(workspaceRoot: string) {
    this.workspaceRoot = workspaceRoot;
  }

  async isDirty(): Promise<boolean> {
    const status = await this.execGit(["status", "--porcelain"]);
    return status.trim().length > 0;
  }

  async getStatusPorcelain(): Promise<string> {
    return this.execGit(["status", "--porcelain"]);
  }

  async listChangedFiles(): Promise<string[]> {
    const status = await this.getStatusPorcelain();
    return status
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => line.slice(3).trim());
  }

  async stash(message: string): Promise<string> {
    return this.execGit(["stash", "push", "-u", "-m", message]);
  }

  async popStash(): Promise<string> {
    return this.execGit(["stash", "pop"]);
  }

  async rollbackWorkspace(): Promise<string> {
    const restore = await this.execGit(["restore", "--staged", "--worktree", "."]);
    const clean = await this.execGit(["clean", "-fd"]);
    return `${restore}\n${clean}`.trim();
  }

  async snapshot(maxDiffBytes: number): Promise<GitSnapshot> {
    const branch = await this.execGit(["rev-parse", "--abbrev-ref", "HEAD"]);
    const headSha = await this.execGit(["rev-parse", "HEAD"]);
    const statusPorcelain = await this.getStatusPorcelain();
    const diffNameOnly = await this.execGit(["diff", "--name-only"]);
    const diffStat = await this.execGit(["diff", "--stat"]);
    let diffBody = await this.execGit(["diff"]);
    if (maxDiffBytes >= 0 && Buffer.byteLength(diffBody, "utf8") > maxDiffBytes) {
      diffBody = diffBody.slice(0, maxDiffBytes) + "\n...[diff truncated]";
    }
    return {
      branch: branch.trim(),
      headSha: headSha.trim(),
      statusPorcelain,
      diffNameOnly,
      diffStat,
      diffBody,
    };
  }

  private async execGit(args: string[]): Promise<string> {
    const { stdout } = await execAsync(["git", ...args].join(" "), {
      cwd: this.workspaceRoot,
      maxBuffer: 1024 * 1024 * 10,
    });
    return stdout;
  }
}
