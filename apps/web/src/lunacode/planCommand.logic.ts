/**
 * Parses `/plan <prompt>` only when non-empty prompt text follows the command.
 * Bare `/plan`, `/plan   `, and unrelated commands like `/planning` stay untouched.
 */
export function parseOneStepPlanCommand(rawText: string): string | null {
  const trimmedStart = rawText.trimStart();
  if (!/^\/plan\s+/i.test(trimmedStart)) return null;
  const prompt = trimmedStart.replace(/^\/plan\s+/i, "").trim();
  return prompt.length > 0 ? prompt : null;
}
