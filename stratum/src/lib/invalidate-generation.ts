/** Invalidates replies owned by an earlier browser request before aborting or releasing its view.
 * @param generation The view-owned mutable counter, a nonnegative integer used only on the UI thread.
 * @returns Nothing; subsequent ownership checks reject the previous counter value.
 * Keeping counter mutation separate from DOM refs also avoids treating it as a captured DOM node.
 */
export function invalidateGeneration(generation: { current: number }): void {
  generation.current += 1;
}
