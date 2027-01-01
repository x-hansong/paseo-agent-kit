import assert from "node:assert/strict";
import test from "node:test";
import { selectApplicableProfiles } from "../server/modules/ref-fork/fork.ts";

test("selectApplicableProfiles preserves daemon order, deduplicates by id, and filters unavailable providers", () => {
  const raw = [
    { id: "p_neon", name: "Gemini 4 Neon", provider: "better-paseo-antigravity" },
    { id: "p_droid", name: "Opus 5.5", provider: "factory-droid" },
    { id: "p_astra", name: "Astra", provider: "codex" },
    { id: "p_neon", name: "Gemini 4 Neon Dup", provider: "better-paseo-antigravity" },
    { id: "p_grok", name: "Grok 4.7", provider: "grok" },
    { id: "p_pi", name: "Pi-Astra", provider: "pi" },
  ];

  const ready = new Set(["better-paseo-antigravity", "codex", "pi"]);
  const filtered = selectApplicableProfiles(raw, ready);
  assert.deepEqual(
    filtered.map((p) => p.name),
    ["Gemini 4 Neon", "Astra", "Pi-Astra"],
  );

  // When provider snapshot is unavailable (null), preserve full deduplicated order.
  const fallback = selectApplicableProfiles(raw, null);
  assert.deepEqual(
    fallback.map((p) => p.name),
    ["Gemini 4 Neon", "Opus 5.5", "Astra", "Grok 4.7", "Pi-Astra"],
  );
});
