import { spawn } from "child_process";

export interface WslExecOptions {
  cwd?: string;
}

export interface WslExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

/**
 * Safely escape a string to be embedded as a single-quoted bash literal.
 * Example: abc'def -> 'abc'"'"'def'
 */
function bashEscape(value: string): string {
  return `'${value.replace(/'/g, `'"'"'`)}'`;
}

/**
 * Build a command that changes directory then runs the given command.
 * - On Windows local: convert cwd via wslpath
 * - On Remote-WSL (linux): use cwd as-is
 */
function buildCommand(command: string, options?: WslExecOptions): string {
  if (!options?.cwd) return command;

  const escapedCwd = bashEscape(options.cwd);

  if (process.platform === "win32") {
    // Note: wslpath exists inside WSL. When calling via wsl.exe, this is safe.
    return `cd "$(wslpath -a ${escapedCwd})" && ${command}`;
  }

  // Remote-WSL (linux): cwd is already a linux path
  return `cd ${escapedCwd} && ${command}`;
}

/**
 * Execute a command in the appropriate environment.
 * - Windows local VS Code: run via wsl.exe bash -lc
 * - Remote-WSL (linux): run via bash -lc directly (DO NOT call wsl.exe)
 */
export function execWsl(command: string, options?: WslExecOptions): Promise<WslExecResult> {
  const fullCommand = buildCommand(command, options);

  return new Promise<WslExecResult>((resolve, reject) => {
    const isWindows = process.platform === "win32";

    const exe = isWindows ? "wsl.exe" : "bash";
    const args = isWindows ? ["bash", "-lc", fullCommand] : ["-lc", fullCommand];

    const child = spawn(exe, args, { windowsHide: true });

    let stdout = "";
    let stderr = "";

    child.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));

    child.on("error", reject);
    child.on("close", (code: number | null) => {
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}

/**
 * Exported helper (kept for compatibility with existing callers).
 */
export function bashEscapeLiteral(value: string): string {
  return bashEscape(value);
}
