import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createElement, isValidElement, type ReactNode } from "react";
import { renderToString } from "react-dom/server";

type FormProps = { onSubmit: (e: { preventDefault: () => void }) => Promise<void> };

// Same method as builder-copilot-failure.test.tsx: no DOM package, so the real component is
// rendered on the server and its state lives in `slots` between two renders.
const h = vi.hoisted(() => ({
  slots: [] as unknown[],
  cursor: 0,
  panel: null as unknown,
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const useState = (initial: unknown) => {
    const slot = h.cursor++;
    if (!(slot in h.slots)) {
      h.slots[slot] = typeof initial === "function" ? initial() : initial;
    }
    const setState = (next: unknown) => {
      h.slots[slot] = typeof next === "function" ? next(h.slots[slot]) : next;
    };
    return [h.slots[slot], setState];
  };
  return { ...actual, useState };
});

vi.mock("motion/react", () => ({
  AnimatePresence: ({ children }: { children?: ReactNode }) => children,
  useReducedMotion: () => false,
  motion: {
    button: () => null,
    div: ({ children }: { children?: ReactNode }) => {
      h.panel = children;
      return children;
    },
  },
}));

import { CopilotFloatingPill } from "@/components/builder/CopilotFloatingPill";

const onApply = vi.fn();
const onStreamEnd = vi.fn();

function render(): string {
  h.cursor = 0;
  return renderToString(
    createElement(CopilotFloatingPill, {
      isOpen: true,
      onOpenChange: vi.fn(),
      onApply,
      onStreamEnd,
      initialPrompt: "change the page",
    })
  );
}

function findForm(node: ReactNode): FormProps | null {
  if (Array.isArray(node)) {
    return node.map(findForm).find((form) => form !== null) ?? null;
  }
  if (!isValidElement<FormProps & { children?: ReactNode }>(node)) return null;
  return node.type === "form" ? node.props : findForm(node.props.children);
}

/** Sends the prompt, lets the server answer with `answer`, and returns the panel afterwards. */
async function panelAfter(answer: string): Promise<string> {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(answer)));
  render();
  const form = findForm(h.panel as ReactNode);
  if (!form) throw new Error("Copilot form not found");
  await form.onSubmit({ preventDefault: () => {} });
  return render();
}

describe("Copilot panel: what goes on the page", () => {
  beforeEach(() => {
    h.slots = [];
    onApply.mockReset();
    onStreamEnd.mockReset();
  });
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ["an error object", '{"error":"I cannot help with that request."}'],
    ["an error object in a list", '[{"error":"I cannot help with that request."}]'],
    ["a message object", '{"message":"I am sorry.","type":"refusal"}'],
    ["an empty object", "{}"],
  ])("leaves the page alone when the answer is %s", async (_name, answer) => {
    const html = await panelAfter(answer);

    expect(onApply).not.toHaveBeenCalled();
    expect(onStreamEnd).toHaveBeenCalledTimes(1);
    expect(html).toContain("Your page was not changed");
    expect(html).not.toContain("applied to your config");
  });

  it.each([
    ["a good page", [{ type: "Header", title: "Fleet" }]],
    ["a page with one unknown part", [{ type: "Header", title: "Fleet" }, { type: "Carousel3D" }]],
    ["a known part with a wrong property", [{ type: "Header", title: "Fleet", size: "huge" }]],
    ["an empty page, for a prompt like 'remove everything'", []],
  ])("still applies %s", async (_name, components) => {
    const html = await panelAfter(JSON.stringify(components));

    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply.mock.calls[0][0]).toEqual(components);
    expect(html).toContain("applied to your config");
  });
});
