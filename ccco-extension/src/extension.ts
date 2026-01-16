import * as path from "path";
import * as fs from "fs/promises";
import * as vscode from "vscode";
import { CodexTerminalController } from "./codexTerminalController";
import { CCCOViewProvider, CCCOState } from "./cccoViewProvider";
import { GitAdapter } from "./gitAdapter";
import { HandoffBuilder } from "./handoffBuilder";
import { LogWriter } from "./logWriter";
import { TriggerDetector, TriggerMatch } from "./triggerDetector";
import { isAllowed, normalizePath } from "./allowlist";

const BUFFER_LINES = 200;

type PendingImplementation = {
  allowlist: string[];
  stashMessage: string | null;
};

export function activate(context: vscode.ExtensionContext): void {
  const controller = new CCCOController();
  const viewProvider = new CCCOViewProvider();

  context.subscriptions.push(
    vscode.window.registerTreeDataProvider("cccoView", viewProvider),
    vscode.commands.registerCommand("ccco.start", () => controller.start(viewProvider)),
    vscode.commands.registerCommand("ccco.stop", () => controller.stop(viewProvider)),
    vscode.commands.registerCommand("ccco.markDone", () => controller.markDone(viewProvider)),
    vscode.commands.registerCommand("ccco.openHandoffLog", () => controller.openHandoffLog())
  );
}

export function deactivate(): void {
  // No-op
}

class CCCOController {
  private state: CCCOState = "Idle";
  private listener: vscode.Disposable | null = null;
  private triggerDetector: TriggerDetector | null = null;
  private pending: PendingImplementation | null = null;
  private inFlight = false;
  private lastEvent = "(none)";
  private lastTrigger = "(none)";

  start(view: CCCOViewProvider): void {
    if (this.state === "Running" || this.state === "Error") {
      return;
    }
    const config = getConfig();
    this.triggerDetector = new TriggerDetector(
      BUFFER_LINES,
      config.cooldownSeconds,
      config.triggerRegex
    );
    const terminalDataEvent = getTerminalDataEvent();
    if (!terminalDataEvent) {
      this.state = "Error";
      this.lastEvent = "ERROR";
      this.updateView(view);
      return;
    }
    this.listener = terminalDataEvent((event) => {
      if (!config.triggerTerminalNames.includes(event.terminal.name)) {
        return;
      }
      if (
        config.ignoreSelfPayload
        && event.terminal.name === config.terminalName
        && containsSelfPayloadMarker(event.data, config.selfPayloadMarkers)
      ) {
        return;
      }
      if (!this.triggerDetector) {
        return;
      }
      const match = this.triggerDetector.ingest(event.data);
      if (match) {
        void this.handleTrigger(match, view);
      }
    });
    this.state = "Running";
    this.updateView(view);
    void this.openHandoffLog();
  }

  stop(view: CCCOViewProvider): void {
    this.listener?.dispose();
    this.listener = null;
    this.triggerDetector = null;
    this.state = "Idle";
    this.updateView(view);
  }

  async markDone(view: CCCOViewProvider): Promise<void> {
    if (!this.pending) {
      return;
    }
    const workspaceRoot = getWorkspaceRoot();
    if (!workspaceRoot) {
      return;
    }
    const logWriter = new LogWriter(getHandoffLogPath(workspaceRoot));
    const git = new GitAdapter(workspaceRoot);

    try {
      const violations = await this.findAllowlistViolations(git, this.pending.allowlist);
      if (violations.length > 0) {
        try {
          await git.rollbackWorkspace();
        } catch (error) {
          await logWriter.write("ROLLBACK_FAILED", { error: String(error), violations });
          this.state = "Error";
          this.lastEvent = "ROLLBACK_FAILED";
          this.updateView(view);
          return;
        }
      }

      if (this.pending.stashMessage) {
        await git.popStash();
        await logWriter.write("STASH_POPPED", { message: this.pending.stashMessage });
      }
      await logWriter.write("IMPLEMENTATION_DONE", { violations });
      this.lastEvent = "IMPLEMENTATION_DONE";
      this.pending = null;
      this.updateView(view);
    } catch (error) {
      await logWriter.write("ERROR", { error: String(error) });
      this.state = "Error";
      this.lastEvent = "ERROR";
      this.updateView(view);
    }
  }

  async openHandoffLog(): Promise<void> {
    const workspaceRoot = getWorkspaceRoot();
    if (!workspaceRoot) {
      return;
    }
    const logPath = getHandoffLogPath(workspaceRoot);
    await ensureLogFile(logPath);
    const terminal = vscode.window.terminals.find((term) => term.name === "CCCO Log")
      ?? vscode.window.createTerminal({
        name: "CCCO Log",
        cwd: workspaceRoot,
      });
    terminal.show(true);
    terminal.sendText(`tail -n 200 -f \"${logPath}\"`, true);
  }

  private async handleTrigger(match: TriggerMatch, view: CCCOViewProvider): Promise<void> {
    if (this.inFlight) {
      return;
    }
    this.inFlight = true;
    const workspaceRoot = getWorkspaceRoot();
    if (!workspaceRoot) {
      this.inFlight = false;
      return;
    }
    const logWriter = new LogWriter(getHandoffLogPath(workspaceRoot));
    const git = new GitAdapter(workspaceRoot);
    const config = getConfig();

    try {
      this.lastTrigger = match.normalizedText;
      await logWriter.write("TRIGGER_DETECTED", {
        raw: match.rawText,
        normalized: match.normalizedText,
        matchedAt: match.matchedAt,
      });

      await logWriter.write("PREFLIGHT_DONE", { workspaceRoot });

      const changedFiles = await git.listChangedFiles();
      const dirtyTree = changedFiles.length > 0;
      if (dirtyTree) {
        await logWriter.write("DIRTY_TREE_DETECTED", { files: changedFiles });
      }

      let stashMessage: string | null = null;
      if (dirtyTree && config.autoStash) {
        stashMessage = `ccco pre-handoff ${new Date().toISOString()}`;
        await git.stash(stashMessage);
        await logWriter.write("STASH_CREATED", { message: stashMessage });
      }

      const allowlist = buildAllowlist(config.allowlistDefault, changedFiles);
      const handoffBuilder = new HandoffBuilder(git);
      const { filePath } = await handoffBuilder.build({
        workspaceRoot,
        handoffDir: config.handoffDir,
        maxDiffBytes: config.maxDiffBytes,
        trigger: match,
        allowlist,
        dirtyTree,
        stashMessage,
      });
      await logWriter.write("HANDOFF_DOC_WRITTEN", { filePath });

      const payload = buildCodexPayload({
        handoffPath: filePath,
        allowlist,
        dirtyTree,
        stashMessage,
      });
      const terminalController = new CodexTerminalController(config.terminalName);
      terminalController.sendPayload(payload);
      await logWriter.write("CODEX_INVOKED", { terminalName: config.terminalName });

      this.pending = { allowlist, stashMessage };
      this.lastEvent = "CODEX_INVOKED";
      this.updateView(view);
    } catch (error) {
      await logWriter.write("ERROR", { error: String(error) });
      this.state = "Error";
      this.lastEvent = "ERROR";
      this.updateView(view);
    } finally {
      this.inFlight = false;
    }
  }

  private async findAllowlistViolations(git: GitAdapter, allowlist: string[]): Promise<string[]> {
    const changedFiles = await git.listChangedFiles();
    return changedFiles.filter((file) => !isAllowed(normalizePath(file), allowlist));
  }

  private updateView(view: CCCOViewProvider): void {
    view.update({
      state: this.state,
      lastEvent: this.lastEvent,
      lastTrigger: this.lastTrigger,
    });
  }
}

type TerminalDataWriteEvent = {
  terminal: vscode.Terminal;
  data: string;
};

function getTerminalDataEvent():
  | ((listener: (event: TerminalDataWriteEvent) => unknown) => vscode.Disposable)
  | null {
  const windowAny = vscode.window as typeof vscode.window & {
    onDidWriteTerminalData?: (listener: (event: TerminalDataWriteEvent) => unknown) => vscode.Disposable;
  };
  if (!windowAny.onDidWriteTerminalData) {
    return null;
  }
  return windowAny.onDidWriteTerminalData.bind(vscode.window);
}

function buildCodexPayload(params: {
  handoffPath: string;
  allowlist: string[];
  dirtyTree: boolean;
  stashMessage: string | null;
}): string {
  return [
    `Handoff doc: ${params.handoffPath}`,
    "必ず doc を最初に読め",
    `Allowlist: ${params.allowlist.join(", ")}`,
    `Dirty tree: ${params.dirtyTree}`,
    `Stash: ${params.stashMessage ?? "none"}`,
    "Acceptance criteria:",
    "- multi-line trigger detection",
    "- stash on dirty tree and pop after implementation",
    "- handoff doc with max info",
    "- single sendText payload",
    "- handoff.log SSOT",
    "Implement immediately.",
  ].join("\n");
}

function buildAllowlist(defaults: string[], changedFiles: string[]): string[] {
  const combined = new Set<string>();
  for (const entry of defaults) {
    combined.add(normalizePath(entry));
  }
  for (const file of changedFiles) {
    combined.add(normalizePath(file));
  }
  return Array.from(combined);
}

function getWorkspaceRoot(): string | null {
  const folder = vscode.workspace.workspaceFolders?.[0];
  return folder?.uri.fsPath ?? null;
}

function getConfig(): {
  triggerRegex: string;
  cooldownSeconds: number;
  triggerTerminalNames: string[];
  terminalName: string;
  handoffDir: string;
  maxDiffBytes: number;
  autoStash: boolean;
  allowlistDefault: string[];
  ignoreSelfPayload: boolean;
  selfPayloadMarkers: string[];
} {
  const config = vscode.workspace.getConfiguration("ccco");
  return {
    triggerRegex: config.get<string>("trigger.regex", ""),
    cooldownSeconds: config.get<number>("trigger.cooldownSeconds", 30),
    triggerTerminalNames: config.get<string[]>("trigger.terminalNames", ["Codex", "CC"]),
    terminalName: config.get<string>("codex.terminalName", "Codex"),
    handoffDir: config.get<string>("handoff.dir", ".ccco/handoff"),
    maxDiffBytes: config.get<number>("handoff.maxDiffBytes", 200000),
    autoStash: config.get<boolean>("autoStashOnDirtyTree", true),
    allowlistDefault: config.get<string[]>("allowlist.default", ["ccco-extension/**"]),
    ignoreSelfPayload: config.get<boolean>("trigger.ignoreSelfPayload", true),
    selfPayloadMarkers: config.get<string[]>("trigger.selfPayloadMarkers", [
      "Handoff doc:",
      "Allowlist:",
      "Acceptance criteria:",
      "Implement immediately.",
      "必ず doc を最初に読め",
    ]),
  };
}

function getHandoffLogPath(workspaceRoot: string): string {
  return path.join(workspaceRoot, ".ccco", "handoff.log");
}

async function ensureLogFile(logPath: string): Promise<void> {
  await fs.mkdir(path.dirname(logPath), { recursive: true });
  try {
    await fs.access(logPath);
  } catch {
    await fs.writeFile(logPath, "", "utf8");
  }
}

function containsSelfPayloadMarker(data: string, markers: string[]): boolean {
  return markers.some((marker) => data.includes(marker));
}
