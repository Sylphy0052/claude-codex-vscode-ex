import * as vscode from "vscode";

export class CodexTerminalController {
  private readonly terminalName: string;

  constructor(terminalName: string) {
    this.terminalName = terminalName;
  }

  ensureTerminal(): vscode.Terminal {
    const existing = vscode.window.terminals.find((term) => term.name === this.terminalName);
    if (existing) {
      return existing;
    }
    return vscode.window.createTerminal({ name: this.terminalName });
  }

  sendPayload(payload: string): void {
    const terminal = this.ensureTerminal();
    terminal.show(true);
    terminal.sendText(payload, true);
  }
}
