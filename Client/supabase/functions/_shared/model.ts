/**
 * The OpenAI model both functions use, and the request options it needs.
 *
 * One place, so a model change is one setting and not a search through two
 * files. The model comes from the function setting OPENAI_MODEL; without it the
 * default below is used. gpt-4o-mini is switched off by OpenAI on 14 January
 * 2027 (bug hunt V4-07), so the default is its replacement. Setting
 * OPENAI_MODEL=gpt-4o-mini still works as a way back until then.
 *
 * The two model families take different options on Chat Completions:
 *
 * - gpt-4o and older: `temperature` and `max_tokens`.
 * - gpt-6-luna and newer: `max_completion_tokens` (`max_tokens` is deprecated).
 *   `temperature` is not sent, because OpenAI does not say the model accepts it.
 *   `reasoning_effort` is "none": function calling only works with "none", and
 *   with the default (medium) the thinking tokens count toward the token limit,
 *   so a short limit can end with an empty visible answer.
 */

export const DEFAULT_MODEL = "gpt-6-luna";

/** The configured model name, or the default when the setting is empty. */
export function resolveModel(configured: string | undefined | null): string {
  const name = (configured ?? "").trim();
  return name || DEFAULT_MODEL;
}

/** gpt-3.5, gpt-4, gpt-4o, gpt-4o-mini and the dated snapshots of those. */
function isLegacyChatModel(model: string): boolean {
  return /^gpt-(3\.5|4)(?![0-9])/i.test(model.trim());
}

/**
 * The model, token limit and sampling options for one chat completion.
 * Spread the result into the request body next to `messages` (and `tools`).
 */
export function modelOptions(
  model: string,
  options: { maxOutputTokens: number; temperature: number },
): Record<string, unknown> {
  if (isLegacyChatModel(model)) {
    return {
      model,
      temperature: options.temperature,
      max_tokens: options.maxOutputTokens,
    };
  }

  return {
    model,
    reasoning_effort: "none",
    max_completion_tokens: options.maxOutputTokens,
  };
}
