import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { Brand } from "./brand";

it("renders the local logo without attributes blocked by the production CSP", () => {
  const html = renderToStaticMarkup(createElement(Brand));
  expect(html).toContain('src="/brand/stratum-symbol.png"');
  expect(html).toContain('alt=""');
  expect(html).not.toMatch(/\sstyle=/);
  expect(html).toContain("Engineering Studio &amp; Academy");
});
