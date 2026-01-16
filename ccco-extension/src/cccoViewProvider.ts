import * as vscode from "vscode";

export type CCCOState = "Idle" | "Running" | "Error";

export type CCCOViewModel = {
  state: CCCOState;
  lastEvent: string;
  lastTrigger: string;
};

export class CCCOViewProvider implements vscode.TreeDataProvider<CCCOItem> {
  private readonly _onDidChangeTreeData = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;
  private viewModel: CCCOViewModel;

  private readonly statusRoot = new CCCOItem("Status", vscode.TreeItemCollapsibleState.Expanded);
  private readonly actionsRoot = new CCCOItem("Actions", vscode.TreeItemCollapsibleState.Expanded);

  constructor() {
    this.viewModel = {
      state: "Idle",
      lastEvent: "(none)",
      lastTrigger: "(none)",
    };
  }

  update(viewModel: Partial<CCCOViewModel>): void {
    this.viewModel = { ...this.viewModel, ...viewModel };
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(element: CCCOItem): vscode.TreeItem {
    return element;
  }

  getChildren(element?: CCCOItem): CCCOItem[] {
    if (!element) {
      return [this.statusRoot, this.actionsRoot];
    }
    if (element === this.statusRoot) {
      return [
        new CCCOItem("State", vscode.TreeItemCollapsibleState.None, undefined, this.viewModel.state),
        new CCCOItem("Trigger", vscode.TreeItemCollapsibleState.None, undefined, this.viewModel.lastTrigger),
        new CCCOItem("Last Event", vscode.TreeItemCollapsibleState.None, undefined, this.viewModel.lastEvent),
      ];
    }
    if (element === this.actionsRoot) {
      return [
        new CCCOItem("Start", vscode.TreeItemCollapsibleState.None, "ccco.start"),
        new CCCOItem("Stop", vscode.TreeItemCollapsibleState.None, "ccco.stop"),
        new CCCOItem("Mark Implementation Done", vscode.TreeItemCollapsibleState.None, "ccco.markDone"),
        new CCCOItem("Open Handoff Log", vscode.TreeItemCollapsibleState.None, "ccco.openHandoffLog"),
      ];
    }
    return [];
  }
}

class CCCOItem extends vscode.TreeItem {
  constructor(
    label: string,
    collapsibleState: vscode.TreeItemCollapsibleState,
    commandId?: string,
    description?: string
  ) {
    super(label, collapsibleState);
    if (description) {
      this.description = description;
    }
    if (commandId) {
      this.command = { command: commandId, title: label };
    }
  }
}
