import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { validateComponentNode } from "@/lib/validation";
import { COPILOT_SYSTEM_PROMPT } from "@/lib/copilot-prompt";
import { Statistic } from "@/registry/components/Statistic";

describe("Copilot output resilience (live test findings, Dec 2026)", () => {
  it("accepts responsive Grid columns/gap objects by collapsing to the widest breakpoint", () => {
    const res = validateComponentNode({
      type: "Grid",
      columns: { md: 3 },
      gap: { base: 2, lg: 4 },
      items: [{ type: "Card", title: "Starter", subtitle: "$9/mo" }],
    });
    expect(res.valid).toBe(true);
    expect(res.data.columns).toBe(3);
    expect(res.data.gap).toBe(4);
  });

  it("still rejects junk Grid columns", () => {
    expect(validateComponentNode({ type: "Grid", columns: { foo: [] } }).valid).toBe(false);
  });

  it("shows trendValue when trend is an object without a value", () => {
    const html = renderToStaticMarkup(
      createElement(Statistic, {
        label: "Revenue",
        value: "$124.5K",
        trend: { direction: "up", sentiment: "positive" },
        trendValue: "+8%",
      })
    );
    expect(html).toContain("+8%");
  });

  it("system prompt no longer leaks [object Object] and documents Grid/trend shapes", () => {
    expect(COPILOT_SYSTEM_PROMPT).not.toContain("[object Object]");
    expect(COPILOT_SYSTEM_PROMPT).toContain("columns?: 1 | 2 | 3 | 4");
    expect(COPILOT_SYSTEM_PROMPT).toContain("trend.value");
  });
});
