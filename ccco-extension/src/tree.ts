import * as vscode from "vscode";

export type OrchestratorState = "Idle" | "Running" | "Blocked" | "Error";

export interface LatestRequestInfo {
  id: string;
  goal?: string;
}

class CCCOItem extends vscode.TreeItem {
  public readonly children?: CCCOItem[];

  constructor(
    label: string,
    collapsibleState: vscode.TreeItemCollapsibleState,
    children?: CCCOItem[],
    command?: vscode.Command,
    description?: string
  ) {
    super(label, collapsibleState);
    this.children = children;
    if (command) {
      this.command = command;
    }
    if (description) {
      this.description = description;
    }
  }
}

export class CCCOTreeProvider implements vscode.TreeDataProvider<CCCOItem> {
  private readonly onDidChangeTreeDataEmitter = new vscode.EventEmitter<CCCOItem | undefined>();
  public readonly onDidChangeTreeData = this.onDidChangeTreeDataEmitter.event;

  private state: OrchestratorState = "Idle";
  private latestRequest: LatestRequestInfo | null = null;
  private stopQuestion: string | null = null;

  getTreeItem(element: CCCOItem): vscode.TreeItem {
    return element;
  }

  getChildren(element?: CCCOItem): Thenable<CCCOItem[]> {
    if (!element) {
      return Promise.resolve([this.buildStatusNode(), this.buildLatestNode(), this.buildActionsNode()]);
    }

    return Promise.resolve(element.children ?? []);
  }

  updateState(state: OrchestratorState): void {
    this.state = state;
    this.refresh();
  }

  updateLatestRequest(request: LatestRequestInfo | null): void {
    this.latestRequest = request;
    this.refresh();
  }

  updateStopQuestion(message: string | null): void {
    this.stopQuestion = message;
    this.refresh();
  }

  private buildStatusNode(): CCCOItem {
    const stateChild = new CCCOItem(`State: ${this.state}`, vscode.TreeItemCollapsibleState.None);
    const children: CCCOItem[] = [stateChild];

    if (this.stopQuestion) {
      children.push(
        new CCCOItem(
          "STOP_QUESTION",
          vscode.TreeItemCollapsibleState.None,
          undefined,
          undefined,
          this.stopQuestion
        )
      );
    }

    return new CCCOItem("Status", vscode.TreeItemCollapsibleState.Expanded, children);
  }

  private buildLatestNode(): CCCOItem {
    const children: CCCOItem[] = [];
    if (this.latestRequest) {
      children.push(
        new CCCOItem(`id: ${this.latestRequest.id}`, vscode.TreeItemCollapsibleState.None)
      );
      if (this.latestRequest.goal) {
        children.push(
          new CCCOItem(`goal: ${this.latestRequest.goal}`, vscode.TreeItemCollapsibleState.None)
        );
      }
    } else {
      children.push(new CCCOItem("No request", vscode.TreeItemCollapsibleState.None));
    }
    return new CCCOItem("Latest Request", vscode.TreeItemCollapsibleState.Expanded, children);
  }

  private buildActionsNode(): CCCOItem {
    const startCommand: vscode.Command = {
      command: "ccco.start",
      title: "Start"
    };
    const stopCommand: vscode.Command = {
      command: "ccco.stop",
      title: "Stop"
    };

    const children = [
      new CCCOItem("Start", vscode.TreeItemCollapsibleState.None, undefined, startCommand),
      new CCCOItem("Stop", vscode.TreeItemCollapsibleState.None, undefined, stopCommand)
    ];

    return new CCCOItem("Actions", vscode.TreeItemCollapsibleState.Expanded, children);
  }

  private refresh(): void {
    this.onDidChangeTreeDataEmitter.fire(undefined);
  }
}
