import { proseLines, sanitizeDraft, type ParsedSuggestion } from "./parser.ts";

const status = /^(?:[✅✔✓\s-]*)(?:已完成|完成|测试(?:全部)?通过|全部通过|done|completed|(?:all )?tests passed)[.!。！\s]*$/i;
const english = /^(?:would you like me to|want me to|shall I|should I)\s+(.+?)\s*\?$/i;
const chinese = /^(?:是否需要我|需要我|要不要我|要我)(.+?)(?:吗|么)?[？?]$/;
const offer = /^我可以(.+?)[，,]\s*需要吗[？?]$/;

export function extractLocalFallback(replyText: string): ParsedSuggestion | null {
  const paragraphs = proseLines(replyText).join("\n").trim().split(/\n\s*\n/);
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
