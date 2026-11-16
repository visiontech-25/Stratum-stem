import { expect, test } from "vitest";
import { createSynchronousCleanup } from "./synchronous-cleanup";

test("cleanup runs synchronously through activation and deactivation, then releases the view", () => {
  const cleanup = createSynchronousCleanup();
  let draft = "private draft";
  const dispose = cleanup.bind(() => {
    draft = "";
  });
  cleanup.clear();
  expect(draft).toBe("");
  draft = "deactivation draft";
  cleanup.clear();
  expect(draft).toBe("");
  dispose();
  draft = "detached view";
  cleanup.clear();
  expect(draft).toBe("detached view");
});

test("a stale lifecycle disposer cannot detach a replacement binding", () => {
  const cleanup = createSynchronousCleanup();
  let first = 0,
    second = 0;
  const disposeFirst = cleanup.bind(() => {
    first++;
  });
  const disposeSecond = cleanup.bind(() => {
    second++;
  });
  disposeFirst();
  cleanup.clear();
  expect(first).toBe(0);
  expect(second).toBe(1);
  disposeSecond();
});
