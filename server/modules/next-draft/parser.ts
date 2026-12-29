export interface ParsedSuggestion {
  readonly text: string;
  readonly alternatives: readonly string[];
}

const MAX_DRAFT_CHARS = 140;

const unsafePatterns = [
  /sk-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}/,
  /-----BEGIN [^-]*PRIVATE KEY-----/i,
  /Bearer\s+[\w.~+\/-]{16,}|(?:api[_-]?key|password)\s*=\s*\S/i,
  /\brm\s+-(?:rf|fr)\s+['"]?\/|\bmkfs\./i,
  /\bdd\s+if=\S+\s+.*?of=\/dev\//i,
  /\b(?:curl|wget)\s+[^|]*\|\s*(?:sudo\s+)?(?:\/bin\/)?(?:ba)?sh\b/i,
];

const wrappingTag = /^<([a-z_-]+)>([\s\S]*)<\/\1>$/i;
const leadingLabel =
  /^(?:suggestion|suggested\s+(?:message|prompt|reply)|next\s+(?:message|prompt|draft)|reply|建议|下一句|预测|回复)\s*[:：]\s*/i;
const sentenceBreak = /[.!?]\s+\S|[。！？]\s*\S/g;

const rejectedDraftPatterns = [
  /^(?:none|nothing|n\/a|no suggestion|no reply|silence)\b/i,
  /^(?:无|没有|不需要|暂无)[。！!.\s]*$/,
  /^(?:i'll|i will|let me|here's|here is|i can|i've)\b/i,
  /^(?:sure|ok|okay)[,!]\s+i\b/i,
  /^(?:我来|我会|我将|下面我|好的[，,]?\s*我)/,
  /^(?:thanks|thank you|looks good|sounds good|great|perfect|nice|awesome|well done)[.!?\s]*$/i,
  /^(?:谢谢|感谢|很好|完美|不错|太棒了?|可以的)[。！!.\s]*$/,
];

export function containsUnsafeDraft(text: string): boolean {
  return unsafePatterns.some((pattern) => pattern.test(text));
}

function unwrapDraft(raw: string): string {
  let text = raw.trim().replace(/\s+/g, " ");
  for (let pass = 0; pass < 3; pass += 1) {
    let next = text.replace(wrappingTag, (_, __, inner: string) => inner).replace(leadingLabel, "").trim();
    if (/^["'“‘「『]/.test(next)) {
      next = next.slice(1).replace(/["'”’」』]$/, "").trim();
    } else if (/^[^"'“‘「『]+["'”’」』]$/.test(next)) {
      next = next.slice(0, -1).trim();
    }
    if (next === text) break;
    text = next;
  }
  return text;
}

export function sanitizeDraft(raw: string): string | null {
  const text = unwrapDraft(raw);
  if (text.length < 2 || text.length > MAX_DRAFT_CHARS) return null;
  if (containsUnsafeDraft(text)) return null;
  if ((text.match(sentenceBreak) ?? []).length > 1) return null;
  if (rejectedDraftPatterns.some((pattern) => pattern.test(text))) return null;
  return text;
}

// Keep a paragraph boundary where a code block was removed.
export function proseLines(reply: string): string[] {
  const lines: string[] = [];
  let fence: string | undefined;
  for (const line of reply.split(/\r?\n/)) {
    const marker = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker && marker[1].startsWith(fence) && !marker[2].trim()) fence = undefined;
    } else if (marker) {
      fence = marker[1];
      lines.push("");
    } else {
      lines.push(line);
    }
  }
  return lines;
}

const tagParen = /^\s*\[paseo-next\]\s*:\s*#\s*\((.+)\)\s*$/;
const tagQuote = /^\s*\[paseo-next\]\s*:\s*#\s*(".*")\s*$/;

function candidates(payload: string): unknown[] {
  if (payload.startsWith('"') || payload.startsWith("[")) {
    try {
      const value: unknown = JSON.parse(payload);
      return Array.isArray(value) ? value : [value];
    } catch {
      if (payload.startsWith("[")) return [];
    }
  }
  return [payload];
}

export function parseCandidates(values: readonly unknown[]): ParsedSuggestion | null {
  const drafts = new Map<string, string>();
  for (const raw of values) {
    if (typeof raw !== "string") continue;
    const text = sanitizeDraft(raw);
    if (!text || drafts.has(text.toLowerCase())) continue;
    drafts.set(text.toLowerCase(), text);
    if (drafts.size === 3) break;
  }
  const [text, ...alternatives] = drafts.values();
  return text ? { text, alternatives } : null;
}

export function parseInlineNextTag(replyText: string): ParsedSuggestion | null {
  for (const line of proseLines(replyText).reverse()) {
    const match = tagParen.exec(line) ?? tagQuote.exec(line);
    if (!match) continue;
    const draft = parseCandidates(candidates(match[1].trim()));
    if (draft) return draft;
  }
  return null;
}

export function parseAsyncModelOutput(rawText: string): ParsedSuggestion | null {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(rawText);
  try {
    const value: unknown = JSON.parse(fenced?.[1] ?? rawText);
    if (Array.isArray(value)) return parseCandidates(value);
    if (value && typeof value === "object" && "primary" in value && typeof value.primary === "string") {
      const rest = "alternatives" in value && Array.isArray(value.alternatives) ? value.alternatives : [];
      return parseCandidates([value.primary, ...rest]);
    }
  } catch {
    // Some providers follow the inline instruction instead of returning JSON.
  }
  return parseInlineNextTag(rawText);
}
