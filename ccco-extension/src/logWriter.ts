import * as fs from "fs/promises";
import * as path from "path";

export type LogEventType =
  | "TRIGGER_DETECTED"
  | "PREFLIGHT_DONE"
  | "DIRTY_TREE_DETECTED"
  | "STASH_CREATED"
  | "HANDOFF_DOC_WRITTEN"
  | "CODEX_INVOKED"
  | "IMPLEMENTATION_DONE"
  | "STASH_POPPED"
  | "ROLLBACK_FAILED"
  | "ERROR";

export type LogEvent = {
  ts: string;
  type: LogEventType;
  data?: Record<string, unknown>;
};

export class LogWriter {
  private readonly logPath: string;

  constructor(logPath: string) {
    this.logPath = logPath;
  }

  async write(type: LogEventType, data?: Record<string, unknown>): Promise<void> {
    const event: LogEvent = {
      ts: new Date().toISOString(),
      type,
      data,
    };
    await fs.mkdir(path.dirname(this.logPath), { recursive: true });
    await fs.appendFile(this.logPath, JSON.stringify(event) + "\n", "utf8");
  }

  getLogPath(): string {
    return this.logPath;
  }
}
