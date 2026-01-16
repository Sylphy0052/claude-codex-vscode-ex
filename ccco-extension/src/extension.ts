import * as vscode from "vscode";
import { Orchestrator } from "./orchestrator";
import { CCCOTreeProvider } from "./tree";

let orchestrator: Orchestrator | null = null;

export function activate(context: vscode.ExtensionContext): void {
  const channel = vscode.window.createOutputChannel("CCCO");
  channel.appendLine("[CCCO] activate()");
  channel.show(true);
  context.subscriptions.push(channel);

  const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (!workspaceRoot) {
    vscode.window.showErrorMessage("CCCO requires an open workspace folder.");
    return;
  }

  const treeProvider = new CCCOTreeProvider();
  vscode.window.createTreeView("cccoView", { treeDataProvider: treeProvider });

  orchestrator = new Orchestrator(treeProvider, workspaceRoot, channel);

  context.subscriptions.push(
    vscode.commands.registerCommand("ccco.start", async () => {
      if (orchestrator) {
        await orchestrator.start();
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("ccco.stop", async () => {
      if (orchestrator) {
        await orchestrator.stop();
      }
    })
  );
}

export function deactivate(): void {
  if (orchestrator) {
    void orchestrator.stop();
  }
}
