/**
 * A short description inside a longer English sentence, for image models that miss the point of a few words. Measured on
 * MiniMax-H3-Image with the same seeds: 12 short English descriptions were drawn as asked 5 times alone, 11 times this way.
 * It does not make them understand other languages.
 */
export function framed(prompt: string, model: { framed: boolean } | undefined): string {
  const text = prompt.trim();
  if (!model?.framed || !text || text.split(/\s+/).length > 40) return prompt;
  return `A highly detailed image of ${text.replace(/[\s.,;:]+$/, "")}. Everything described is clearly visible, including the place, the actions and the expressions, with light and colors that suit the scene.`;
}

/** A change to a picture, in the words MiniMax-H3-Image was made for. Other models take it as it is. */
export function edited(change: string, model: { framed: boolean } | undefined): string {
  const text = change.trim();
  return !model?.framed || /<Picture \d/.test(text) ? change : `Edit <Picture 1>. ${text.replace(/[\s.,;:]+$/, "")}.`;
}
