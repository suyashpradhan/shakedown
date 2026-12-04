// Model prompts wrap untrusted text (the agent's output, API responses, docs
// pages) in tags like <run> and tell the model everything inside is data. If
// that text contains its own </run>, the model may read what follows as being
// outside the fence. fenceSafe defuses the tags the prompts use, so only the
// prompt's own tags open and close a fence.

const FENCE_TAGS = /<(\/?)(task|run|docs|page|finding|solution)\b/gi;
const DEFUSED_TAGS = /&lt;(\/?)(task|run|docs|page|finding|solution)\b/gi;

/** Untrusted text with every fence tag (`<run>`, `</docs>`, …) defused as `&lt;run`. */
export function fenceSafe(text: string): string {
  return text.replace(FENCE_TAGS, "&lt;$1$2");
}

/**
 * Undoes fenceSafe, for text a model quotes back from a fenced page: the page
 * itself has `<page`, but the model saw, and may quote, `&lt;page`.
 */
export function unfence(text: string): string {
  return text.replace(DEFUSED_TAGS, "<$1$2");
}
