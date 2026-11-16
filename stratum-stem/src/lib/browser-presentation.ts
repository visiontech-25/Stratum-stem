/** Register private DOM clearing only after a component commits; controller construction stays independent of refs.
 * @returns An instance-owned bridge. `bind` accepts a synchronous clearing callback and returns idempotent
 * cleanup; `clear` does nothing while unbound and propagates callback failures. Stale cleanup never removes
 * a newer binding, including a binding of the same callback. No request, timer or shared global state is created.
 */
export function createBrowserPresentation() {
  let handler: (() => void) | undefined;
  let generation = 0;
  return Object.freeze({
    clear() {
      handler?.();
    },
    bind(clear: () => void) {
      const current = ++generation;
      handler = clear;
      return () => {
        if (current !== generation) return;
        handler = undefined;
        generation += 1;
      };
    },
  });
}
