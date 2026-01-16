import * as vscode from "vscode";
import * as path from "path";
import * as fs from "fs/promises";
import yaml from "js-yaml";
import { bashEscapeLiteral, execWsl } from "./wsl";
import { CCCOTreeProvider, LatestRequestInfo, OrchestratorState } from "./tree";

interface ImplementationRequestFile {
  path: string;
}

interface ImplementationRequest {
  id: string;
  files: ImplementationRequestFile[];
  acceptance?: string[];
  goal?: string;
}

interface ParsedRequest {
  request: ImplementationRequest;
  yamlText: string;
}

const IMPLEMENTATION_MARKER = "## IMPLEMENTATION_REQUEST";
const STOP_QUESTION_MARKER = "STOP_QUESTION:";

export class Orchestrator {
  private state: OrchestratorState = "Idle";
  private watchers: vscode.FileSystemWatcher[] = [];
  private readonly tree: CCCOTreeProvider;
  private readonly workspaceRoot: string;
  private readonly channel: vscode.OutputChannel;
  private workspaceWslRoot: string | null = null;
  private latestRequest: LatestRequestInfo | null = null;
  private latestRequestId: string | null = null;
  private pendingRequest: ParsedRequest | null = null;
  private stopQuestion: string | null = null;
  private processingClaude = false;
  private processingCodex = false;

  constructor(tree: CCCOTreeProvider, workspaceRoot: string, channel: vscode.OutputChannel) {
    this.tree = tree;
    this.workspaceRoot = workspaceRoot;
    this.channel = channel;
    const logsDir = path.join(this.workspaceRoot, "logs");
    this.logInfo(`[CCCO] workspaceRoot=${this.workspaceRoot}`);
    this.logInfo(`[CCCO] logsDir=${logsDir}`);
  }

  async start(): Promise<void> {
    if (this.state !== "Idle") {
      return;
    }

    try {
      this.updateState("Running");
      await this.ensureTmuxSession();
      this.startWatchers();
      vscode.window.showInformationMessage("CCCO started.");
    } catch (error) {
      this.handleWslError(error, "Failed to start CCCO.");
    }
  }

  async stop(): Promise<void> {
    if (this.state !== "Error") {
      vscode.window.showWarningMessage(
        "CCCO can only transition to Idle from Error. Stop ignored."
      );
      return;
    }

    this.disposeWatchers();
    this.pendingRequest = null;
    this.stopQuestion = null;
    this.tree.updateStopQuestion(null);
    this.updateState("Idle");
    vscode.window.showInformationMessage("CCCO stopped.");
  }

  private startWatchers(): void {
    this.disposeWatchers();
    const claudeLogPath = path.join(this.workspaceRoot, "logs", "claude.log");
    this.logInfo(`[CCCO] watching ${claudeLogPath}`);
    const claudeWatcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(this.workspaceRoot, "logs/claude.log")
    );
    const codexWatcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(this.workspaceRoot, "logs/codex.log")
    );

    claudeWatcher.onDidChange(() => {
      void this.handleClaudeLogChange();
    });
    claudeWatcher.onDidCreate(() => {
      void this.handleClaudeLogChange();
    });

    codexWatcher.onDidChange(() => {
      void this.handleCodexLogChange();
    });
    codexWatcher.onDidCreate(() => {
      void this.handleCodexLogChange();
    });

    this.watchers.push(claudeWatcher, codexWatcher);
  }

  private disposeWatchers(): void {
    for (const watcher of this.watchers) {
      watcher.dispose();
    }
    this.watchers = [];
  }

  private updateState(next: OrchestratorState): void {
    if (this.state === next) {
      return;
    }
    const allowed = this.allowedTransitions(this.state);
    if (!allowed.has(next)) {
      return;
    }
    this.state = next;
    this.tree.updateState(next);
  }

  private allowedTransitions(current: OrchestratorState): Set<OrchestratorState> {
    switch (current) {
      case "Idle":
        return new Set(["Running"]);
      case "Running":
        return new Set(["Blocked", "Error"]);
      case "Blocked":
        return new Set(["Running", "Error"]);
      case "Error":
        return new Set(["Idle"]);
      default:
        return new Set();
    }
  }

  private async handleClaudeLogChange(): Promise<void> {
    if (this.processingClaude) {
      return;
    }
    this.processingClaude = true;

    try {
      const content = await this.safeReadFile("logs/claude.log");
      if (!content) {
        return;
      }

      const parsed = parseImplementationRequest(content);
      if (!parsed) {
        return;
      }

      this.logInfo(`[CCCO] Detected IMPLEMENTATION_REQUEST id=${parsed.request.id}`);
      this.latestRequest = { id: parsed.request.id, goal: parsed.request.goal };
      this.tree.updateLatestRequest(this.latestRequest);

      if (this.latestRequestId === parsed.request.id) {
        return;
      }

      if (this.state === "Blocked") {
        this.updateState("Running");
      }

      if (this.state !== "Running") {
        return;
      }

      this.latestRequestId = parsed.request.id;
      await this.processRequest(parsed);
    } catch (error) {
      this.logError("[CCCO] error while handling claude.log", error);
      this.handleWslError(error, "Failed to process claude.log.");
    } finally {
      this.processingClaude = false;
    }
  }

  private async handleCodexLogChange(): Promise<void> {
    if (this.processingCodex) {
      return;
    }
    if (!this.pendingRequest) {
      return;
    }
    this.processingCodex = true;

    try {
      const content = await this.safeReadFile("logs/codex.log");
      if (!content) {
        return;
      }

      const stopQuestion = findStopQuestion(content);
      if (stopQuestion) {
        await this.handleStopQuestion(stopQuestion);
        return;
      }

      await this.runPostCodexChecks(this.pendingRequest);
    } catch (error) {
      this.logError("[CCCO] error while handling codex.log", error);
      this.handleWslError(error, "Failed to process codex.log.");
    } finally {
      this.pendingRequest = null;
      this.processingCodex = false;
    }
  }

  private async processRequest(parsed: ParsedRequest): Promise<void> {
    try {
      this.logInfo("[CCCO] checking git dirty...");
      const status = await this.runWslCommand("git status --porcelain");
      const gitDirty = status.trim().length > 0;
      this.logInfo(`[CCCO] gitDirty=${gitDirty}`);
      if (gitDirty) {
        this.updateState("Blocked");
        this.logInfo("[CCCO] blocked: dirty working tree");
        vscode.window.showWarningMessage("Dirty git tree detected. CCCO blocked.");
        return;
      }

      this.logInfo("[CCCO] preparing prompt file...");
      const prompt = buildCodexPrompt(parsed);
      const workspaceWslRoot = await this.getWorkspaceWslRoot();
      const promptJson = JSON.stringify(prompt);
      const promptFile = `/tmp/ccco_prompt_${parsed.request.id}.txt`;
      this.logInfo(`[CCCO] promptFile=${promptFile}`);
      const writeOk = await this.writePromptFile(promptFile, promptJson);
      if (!writeOk) {
        throw new Error("Failed to write prompt file.");
      }

      const codexCommand = buildCodexCommand(
        this.getCodexCommandTemplate(),
        workspaceWslRoot,
        promptFile
      );
      const session = this.getTmuxSession();
      const pane = this.getTmuxPane();
      this.logInfo(`[CCCO] tmuxTarget=${session}:${pane}`);
      this.logInfo(`[CCCO] codexCmd=${codexCommand}`);
      const result = await this.sendCodexCommand(codexCommand);
      this.logInfo(`[CCCO] tmuxSendKeys exit=${result.code}`);
      if (result.stdout.trim().length > 0) {
        this.logInfo(`[CCCO] tmuxSendKeys stdout=${result.stdout.trim()}`);
      }
      if (result.stderr.trim().length > 0) {
        this.logInfo(`[CCCO] tmuxSendKeys stderr=${result.stderr.trim()}`);
      }
      if (result.code !== 0) {
        this.logError("[CCCO] failed: tmux send-keys");
        throw new Error(result.stderr || result.stdout || "tmux send-keys failed");
      }
      this.pendingRequest = parsed;
    } catch (error) {
      this.logError("[CCCO] error during Codex invocation", error);
      this.handleWslError(error, "Failed to invoke Codex.");
    }
  }

  private async runPostCodexChecks(parsed: ParsedRequest): Promise<void> {
    const allowlist = parsed.request.files.map((entry) => entry.path);
    const changedFiles = await this.getChangedFiles();
    const violations = findAllowlistViolations(allowlist, changedFiles, this.workspaceRoot);

    if (violations.length > 0) {
      const rollbackOk = await this.rollback();
      if (!rollbackOk) {
        this.updateState("Error");
        vscode.window.showErrorMessage("Rollback failed after allowlist violation.");
        return;
      }
      this.updateState("Error");
      vscode.window.showErrorMessage(`Allowlist violation: ${violations.join(", ")}`);
      return;
    }

    if (parsed.request.acceptance?.includes("pytest")) {
      const ok = await this.runPytest();
      if (!ok) {
        const rollbackOk = await this.rollback();
        if (!rollbackOk) {
          this.updateState("Error");
          vscode.window.showErrorMessage("Rollback failed after pytest failure.");
          return;
        }
        this.updateState("Error");
        vscode.window.showErrorMessage("Pytest failed. Rolled back.");
        return;
      }
    }
  }

  private async handleStopQuestion(message: string): Promise<void> {
    this.stopQuestion = message;
    this.tree.updateStopQuestion(message);
    this.updateState("Blocked");

    const rollbackEnabled = this.getRollbackOnStopQuestion();
    if (!rollbackEnabled) {
      vscode.window.showWarningMessage(`STOP_QUESTION detected: ${message}`);
      return;
    }

    const status = await this.runWslCommand("git status --porcelain");
    if (status.trim().length === 0) {
      vscode.window.showWarningMessage(`STOP_QUESTION detected: ${message}`);
      return;
    }

    const rollbackOk = await this.rollback();
    if (!rollbackOk) {
      this.updateState("Error");
      vscode.window.showErrorMessage("Rollback failed after STOP_QUESTION.");
      return;
    }

    vscode.window.showWarningMessage(`STOP_QUESTION detected and rolled back: ${message}`);
  }

  private async ensureTmuxSession(): Promise<void> {
    const session = this.getTmuxSession();
    const command = `tmux has-session -t ${session} 2>/dev/null || tmux new-session -d -s ${session}`;
    await this.runWslCommand(command);
  }

  private async sendCodexCommand(
    codexCommand: string
  ): Promise<{ code: number; stdout: string; stderr: string }> {
    const session = this.getTmuxSession();
    const pane = this.getTmuxPane();
    const escapedCommand = bashEscapeLiteral(codexCommand);
    const command = `tmux send-keys -t ${session}:${pane} -l ${escapedCommand} C-m`;
    return execWsl(command, { cwd: this.workspaceRoot });
  }

  private async runPytest(): Promise<boolean> {
    const command = this.getAcceptancePytestCommand();
    const result = await execWsl(command, { cwd: this.workspaceRoot });
    return result.code === 0;
  }

  private async rollback(): Promise<boolean> {
    const restore = await execWsl("git restore --source=HEAD --staged --worktree .", {
      cwd: this.workspaceRoot
    });
    if (restore.code === 0) {
      return true;
    }

    const reset = await execWsl("git reset --hard HEAD", { cwd: this.workspaceRoot });
    return reset.code === 0;
  }

  private async getChangedFiles(): Promise<string[]> {
    const status = await this.runWslCommand("git status --porcelain");
    return parseChangedFiles(status);
  }

  private async safeReadFile(relativePath: string): Promise<string | null> {
    const fullPath = path.join(this.workspaceRoot, relativePath);
    try {
      return await fs.readFile(fullPath, "utf8");
    } catch {
      return null;
    }
  }

  private async runWslCommand(command: string): Promise<string> {
    const result = await execWsl(command, { cwd: this.workspaceRoot });
    if (result.code !== 0) {
      throw new Error(result.stderr || result.stdout || `Command failed: ${command}`);
    }
    return result.stdout;
  }

  private handleWslError(error: unknown, message: string): void {
    this.updateState("Error");
    const detail = error instanceof Error ? error.message : String(error);
    vscode.window.showErrorMessage(`${message} ${detail}`);
  }

  private getCodexCommandTemplate(): string {
    return (
      vscode.workspace.getConfiguration("ccco").get<string>("codexCommandTemplate") ??
      "codex --full-auto -C \"{{WORKSPACE_ROOT}}\" exec - < \"{{PROMPT_FILE}}\""
    );
  }

  private getTmuxSession(): string {
    return vscode.workspace.getConfiguration("ccco").get<string>("tmuxSession") ?? "ccco";
  }

  private getTmuxPane(): string {
    return vscode.workspace.getConfiguration("ccco").get<string>("tmuxPane") ?? "0.0";
  }

  private getRollbackOnStopQuestion(): boolean {
    return vscode.workspace.getConfiguration("ccco").get<boolean>("rollbackOnStopQuestion") ?? true;
  }

  private getAcceptancePytestCommand(): string {
    return (
      vscode.workspace.getConfiguration("ccco").get<string>("acceptancePytestCommand") ??
      "pytest -q"
    );
  }

  private async getWorkspaceWslRoot(): Promise<string> {
    if (this.workspaceWslRoot) {
      return this.workspaceWslRoot;
    }
    if (process.platform !== "win32") {
      this.workspaceWslRoot = this.workspaceRoot;
      return this.workspaceWslRoot;
    }

    const escaped = bashEscapeLiteral(this.workspaceRoot);
    const result = await execWsl(`wslpath -a ${escaped}`, { cwd: this.workspaceRoot });
    if (result.code !== 0 || result.stdout.trim().length === 0) {
      throw new Error("Failed to resolve workspace WSL path.");
    }
    this.workspaceWslRoot = result.stdout.trim();
    return this.workspaceWslRoot;
  }

  private async writePromptFile(wslPath: string, contents: string): Promise<boolean> {
    const encoded = Buffer.from(contents, "utf8").toString("base64");
    const command = `printf '%s' ${bashEscapeLiteral(encoded)} | base64 -d > ${bashEscapeLiteral(wslPath)}`;
    const result = await execWsl(command, { cwd: this.workspaceRoot });
    return result.code === 0;
  }

  private logInfo(message: string): void {
    this.channel.appendLine(message);
  }

  private logError(message: string, error?: unknown): void {
    if (error) {
      this.channel.appendLine(`${message}: ${stringifyError(error)}`);
      return;
    }
    this.channel.appendLine(message);
  }
}

function parseImplementationRequest(logContent: string): ParsedRequest | null {
  const markerIndex = logContent.lastIndexOf(IMPLEMENTATION_MARKER);
  if (markerIndex === -1) {
    return null;
  }

  const afterMarker = logContent.indexOf("\n", markerIndex);
  if (afterMarker === -1) {
    return null;
  }

  const yamlLines: string[] = [];
  const lines = logContent.slice(afterMarker + 1).split("\n");
  for (const line of lines) {
    if (line.trim() === "") {
      break;
    }
    yamlLines.push(line);
  }

  if (yamlLines.length === 0) {
    return null;
  }

  const yamlText = yamlLines.join("\n");
  let data: unknown;
  try {
    data = yaml.load(yamlText);
  } catch {
    return null;
  }

  if (!isImplementationRequest(data)) {
    return null;
  }

  return { request: data, yamlText };
}

function isImplementationRequest(value: unknown): value is ImplementationRequest {
  if (!value || typeof value !== "object") {
    return false;
  }
  const request = value as ImplementationRequest;
  if (typeof request.id !== "string") {
    return false;
  }
  if (!Array.isArray(request.files) || request.files.length === 0) {
    return false;
  }
  for (const entry of request.files) {
    if (!entry || typeof entry.path !== "string") {
      return false;
    }
  }
  if (request.acceptance && !Array.isArray(request.acceptance)) {
    return false;
  }
  if (request.acceptance) {
    for (const entry of request.acceptance) {
      if (typeof entry !== "string") {
        return false;
      }
    }
  }
  if (request.goal && typeof request.goal !== "string") {
    return false;
  }
  return true;
}

function buildCodexPrompt(parsed: ParsedRequest): Record<string, unknown> {
  return {
    allowlist: parsed.request.files.map((entry) => entry.path),
    stop_rule: "If you need clarification, write STOP_QUESTION: <question> and stop.",
    request_yaml: parsed.yamlText
  };
}

function buildCodexCommand(template: string, workspaceRoot: string, promptFile: string): string {
  return template
    .split("{{WORKSPACE_ROOT}}")
    .join(workspaceRoot)
    .split("{{PROMPT_FILE}}")
    .join(promptFile);
}

function stringifyError(error: unknown): string {
  if (error instanceof Error) {
    return error.stack ?? error.message;
  }
  return String(error);
}

function findStopQuestion(content: string): string | null {
  const index = content.lastIndexOf(STOP_QUESTION_MARKER);
  if (index === -1) {
    return null;
  }
  const line = content.slice(index).split("\n")[0];
  return line.replace(STOP_QUESTION_MARKER, "").trim();
}

function parseChangedFiles(statusOutput: string): string[] {
  const files: string[] = [];
  const lines = statusOutput.split("\n").filter((line) => line.trim().length > 0);
  for (const line of lines) {
    const trimmed = line.slice(3).trim();
    if (!trimmed) {
      continue;
    }
    if (trimmed.includes("->")) {
      const parts = trimmed.split("->");
      files.push(parts[parts.length - 1].trim());
    } else {
      files.push(trimmed);
    }
  }
  return files;
}

function normalizePathForComparison(filePath: string, workspaceRoot: string): string {
  let relativePath = filePath;
  if (path.isAbsolute(filePath)) {
    relativePath = path.relative(workspaceRoot, filePath);
  }
  relativePath = relativePath.replace(/\\/g, "/");
  if (relativePath.startsWith("./")) {
    relativePath = relativePath.slice(2);
  }
  relativePath = relativePath.replace(/^\/+/, "");
  return path.posix.normalize(relativePath);
}

function findAllowlistViolations(
  allowlist: string[],
  changedFiles: string[],
  workspaceRoot: string
): string[] {
  const normalizedAllowlist = new Set(
    allowlist.map((entry) => normalizePathForComparison(entry, workspaceRoot))
  );
  const normalizedChanged = changedFiles.map((entry) =>
    normalizePathForComparison(entry, workspaceRoot)
  );

  return normalizedChanged.filter((entry) => !normalizedAllowlist.has(entry));
}
