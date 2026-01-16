export function normalizePath(filePath: string): string {
  return filePath.replace(/\\/g, "/");
}

export function isAllowed(filePath: string, allowlist: string[]): boolean {
  const normalized = normalizePath(filePath);
  return allowlist.some((pattern) => matchPattern(normalized, normalizePath(pattern)));
}

function matchPattern(filePath: string, pattern: string): boolean {
  if (pattern.endsWith("/**")) {
    const base = pattern.slice(0, -3);
    return filePath === base || filePath.startsWith(`${base}/`);
  }
  if (pattern.includes("*")) {
    const regex = globToRegExp(pattern);
    return regex.test(filePath);
  }
  return filePath === pattern;
}

function globToRegExp(glob: string): RegExp {
  const placeholder = "__CCCO_DOUBLE_STAR__";
  let escaped = glob.replace(/[-/\\^$+?.()|[\]{}]/g, "\\$&");
  escaped = escaped.replace(/\*\*/g, placeholder);
  escaped = escaped.replace(/\*/g, "[^/]*");
  escaped = escaped.replace(new RegExp(placeholder, "g"), ".*");
  return new RegExp(`^${escaped}$`);
}
