export type TriggerMatch = {
  rawText: string;
  normalizedText: string;
  matchedAt: string;
};

const NEGATIONS = ["しない", "不要", "やめて", "禁止"];
const POLITE_PATTERNS = [
  "してください",
  "下さい",
  "お願いします",
  "お願い",
  "お願いいたします",
  "してくださいませ",
  "下さいませ",
];

export class TriggerDetector {
  private readonly bufferLines: number;
  private readonly cooldownMs: number;
  private readonly triggerRegex: RegExp | null;
  private lines: string[] = [];
  private partial: string = "";
  private lastTriggeredAt = 0;
  private lastNormalized = "";

  constructor(bufferLines: number, cooldownSeconds: number, triggerRegex: string) {
    this.bufferLines = bufferLines;
    this.cooldownMs = Math.max(0, cooldownSeconds) * 1000;
    this.triggerRegex = triggerRegex.trim() ? new RegExp(triggerRegex, "i") : null;
  }

  ingest(data: string): TriggerMatch | null {
    this.appendData(data);
    return this.evaluate();
  }

  getRecentLines(): string[] {
    return [...this.lines];
  }

  private appendData(data: string): void {
    const combined = this.partial + data;
    const parts = combined.split(/\r?\n/);
    this.partial = parts.pop() ?? "";
    this.lines.push(...parts);
    if (this.lines.length > this.bufferLines) {
      this.lines = this.lines.slice(this.lines.length - this.bufferLines);
    }
  }

  private evaluate(): TriggerMatch | null {
    const bufferedLines = this.partial ? [...this.lines, this.partial] : [...this.lines];
    if (bufferedLines.length === 0) {
      return null;
    }
    const rawText = sanitizeRaw(bufferedLines.join("\n"));
    const normalizedText = normalizeForTrigger(rawText);
    if (!normalizedText) {
      return null;
    }
    if (!normalizedText.includes("codex") || !normalizedText.includes("連携")) {
      return null;
    }
    if (this.triggerRegex && !this.triggerRegex.test(normalizedText)) {
      return null;
    }
    if (containsNegationNear(normalizedText)) {
      return null;
    }
    const now = Date.now();
    if (now - this.lastTriggeredAt < this.cooldownMs) {
      return null;
    }
    if (normalizedText === this.lastNormalized) {
      return null;
    }
    this.lastTriggeredAt = now;
    this.lastNormalized = normalizedText;
    return {
      rawText,
      normalizedText,
      matchedAt: new Date(now).toISOString(),
    };
  }
}

function normalizeForTrigger(input: string): string {
  let text = stripAnsi(input).normalize("NFKC");
  for (const phrase of POLITE_PATTERNS) {
    text = text.split(phrase).join(" ");
  }
  text = text.replace(/[\p{P}\p{S}]/gu, " ");
  text = text.toLowerCase();
  text = text.replace(/\s+/g, " ").trim();
  return text;
}

function sanitizeRaw(input: string): string {
  const stripped = stripAnsi(input);
  return stripped.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "");
}

function stripAnsi(input: string): string {
  return input.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "");
}

function containsNegationNear(text: string): boolean {
  const keywordPositions = findAllPositions(text, "codex").concat(findAllPositions(text, "連携"));
  if (keywordPositions.length === 0) {
    return false;
  }
  for (const negation of NEGATIONS) {
    const negPositions = findAllPositions(text, negation);
    for (const negPos of negPositions) {
      for (const keyPos of keywordPositions) {
        if (Math.abs(negPos - keyPos) <= 20) {
          return true;
        }
      }
    }
  }
  return false;
}

function findAllPositions(text: string, needle: string): number[] {
  const positions: number[] = [];
  let index = text.indexOf(needle);
  while (index !== -1) {
    positions.push(index);
    index = text.indexOf(needle, index + needle.length);
  }
  return positions;
}
