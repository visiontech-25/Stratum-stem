/** Connects a retained controller to its mounted view without reading DOM refs during construction.
 * @returns A synchronous cleanup callback and a binding disposer; an unbound view has no DOM to clear.
 * Bind before controller activation and dispose only after controller deactivation has cleared the view.
 */
export function createSynchronousCleanup() {
  let callback: (() => void) | undefined;
  return {
    clear() {
      callback?.();
    },
    bind(next: () => void) {
      callback = next;
      return () => {
        if (callback === next) callback = undefined;
      };
    },
  };
}
