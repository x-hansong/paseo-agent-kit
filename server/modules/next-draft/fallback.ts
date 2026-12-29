import { containsUnsafeDraft, parseCandidates, proseLines, sanitizeDraft, type ParsedSuggestion } from "./parser.ts";

const status = /^(?:[✅✔✓\s-]*)(?:已完成|完成|测试(?:全部)?通过|全部通过|done|completed|(?:all )?tests passed)[.!。！\s]*$/i;
const english = /^(?:would you like me to|want me to|shall I|should I)\s+(.+?)\s*\?$/i;
const chinese = /^(?:是否需要我|需要我|要不要我|要我)(.+?)(?:吗|么)?[？?]$/;
const offer = /^我可以(.+?)[，,]\s*需要吗[？?]$/;

const selection = /(?:你?(?:想走|想选|想用|更?倾向于?|更?喜欢|选择?|要)哪|\bwhich (?:option|approach|one)\b)[^\n。！？?]{0,80}[?？]?$/i;

function numberedChoices(prose: string): ParsedSuggestion | null {
  const tail = prose.split("\n").slice(-12).join("\n");
  const prompt = selection.exec(tail);
  if (!prompt) return null;
  const list = tail.slice(0, prompt.index).trim();
  const start = list.search(/(?:^|\s)1[.、)]\s+/);
  if (start < 0) return null;
  const items = [...list.slice(start).matchAll(/(?:^|\s)(\d+)[.、)]\s+(.+?)(?=\s+\d+[.、)]\s+|$)/gs)];
  if (items.length < 2 || items.length > 3) return null;
  const labels: string[] = [];
  for (const [, number, raw] of items) {
    if (Number(number) !== labels.length + 1 || containsUnsafeDraft(raw)) return null;
    const label = raw.split("\n")[0].replace(/\*\*|__|`/g, "").trim()
      .split(/(?:[：:]\s+|：|\s+[—–-]\s+)/)[0]
      .replace(/[。；;.!！\s]+$/, "").replace(/\s*[(（][^()（）]*[)）]$/, "");
    labels.push(label.length > 80 ? label.split(/[,，;；。]/)[0] : label);
  }
  const parsed = parseCandidates(labels);
  return parsed?.alternatives.length ? parsed : null;
}

export function extractLocalFallback(replyText: string): ParsedSuggestion | null {
  const prose = proseLines(replyText).join("\n").trim();
  const choices = numberedChoices(prose);
  if (choices) return choices;
  const paragraphs = prose.split(/\n\s*\n/);
  const paragraph = paragraphs.reverse().find((part) => !status.test(part.trim()));
  if (!paragraph) return null;
  const question = paragraph.trim().split(/(?<=[。！])\s*|(?<=[.!])\s+/).at(-1);
  if (!question || /还是|或|\bor\b/i.test(question)) return null;

  const en = english.exec(question);
  const zh = chinese.exec(question) ?? offer.exec(question);
  const action = en ? en[1][0].toUpperCase() + en[1].slice(1)
    : zh?.[1].trim().replace(/^(直接|继续)?(?:顺便|帮你|为你)+/, "$1");
  if (!action || /[?？]|怎么|如何|哪个|什么|哪些/.test(action)) return null;
  const text = sanitizeDraft(action);
  return text ? { text, alternatives: [] } : null;
}
