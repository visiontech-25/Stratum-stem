/** Presentation coordination only. It grants no identity, ownership or server authority. */
export function createAccountPresentationBoundary() {
  let operation: "sign_out" | "revoke_all" | "credentials" | undefined;
  const listeners = new Set<() => void>();
  return {
    isLocked: () => operation !== undefined,
    operation: () => operation,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      if (operation) listener();
      return () => {
        listeners.delete(listener);
      };
    },
    /** Reserve once; a failed presentation clear blocks dispatch but never unlocks the workspace. */
    reserve(next: "sign_out" | "revoke_all" | "credentials"): boolean {
      if (operation) return false;
      operation = next;
      let cleared = true;
      for (const listener of listeners) {
        try {
          listener();
        } catch {
          cleared = false;
        }
      }
      return cleared;
    },
  };
}
export type AccountPresentationBoundary = ReturnType<typeof createAccountPresentationBoundary>;
