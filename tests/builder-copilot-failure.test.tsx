import { describe, it, expect, vi, beforeEach } from "vitest";
import { createElement, isValidElement, type ReactNode } from "react";
import { renderToString } from "react-dom/server";

type PillProps = {
  onApply: (components: unknown[], appName?: string) => void;
  onStreamStart: () => void;
  onStreamEnd: () => void;
};

type ButtonProps = { onClick?: () => unknown; children?: ReactNode };

// There is no DOM package in this repo, so the real page is rendered on the server.
// Its state lives in `slots`: a handler changes a slot, and the next render shows the result.
const h = vi.hoisted(() => ({
  slots: [] as unknown[],
  cursor: 0,
  pill: null as unknown,
  editorValue: "",
  previewValue: "",
  buttons: [] as unknown[],
  saveAppConfig: vi.fn(),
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

vi.mock("next/font/google", () => ({
  Inter: () => ({ variable: "" }),
  Geist: () => ({ variable: "" }),
  Geist_Mono: () => ({ variable: "" }),
}));
vi.mock("next/navigation", () => ({
  useParams: () => ({ appId: "demo" }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: false, userId: null }),
  SignInButton: () => null,
}));
vi.mock("next-themes", () => ({
  useTheme: () => ({ theme: "dark", resolvedTheme: "dark", setTheme: vi.fn() }),
}));
vi.mock("@/actions/apps", () => ({
  getAppConfig: vi.fn(),
  saveAppConfig: h.saveAppConfig,
  publishAppConfig: vi.fn(),
}));
vi.mock("@/components/builder/CopilotFloatingPill", () => ({
  CopilotFloatingPill: (props: PillProps) => {
    h.pill = props;
    return null;
  },
}));
vi.mock("@/components/builder/ConfigEditor", () => ({
  ConfigEditor: ({ value }: { value: string }) => {
    h.editorValue = value;
    return null;
  },
}));
vi.mock("@/components/builder/LivePreview", () => ({
  LivePreview: ({ configStr }: { configStr: string }) => {
    h.previewValue = configStr;
    return null;
  },
}));
vi.mock("@/components/ui/button", () => ({
  Button: (props: ButtonProps) => {
    h.buttons.push(props);
    return null;
  },
}));

import BuilderPage from "@/app/builder/[appId]/page";

const PLACEHOLDER = "<<<REPLACE>>>";

function render(): PillProps {
  h.cursor = 0;
  h.buttons = [];
  renderToString(createElement(BuilderPage));
  return h.pill as PillProps;
}

function textOf(node: ReactNode): string {
  if (typeof node === "string") return node;
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) return textOf(node.props.children);
  return "";
}

async function clickSave(): Promise<string> {
  const save = (h.buttons as ButtonProps[]).find((b) => textOf(b.children).includes("Save Draft"));
  if (!save?.onClick) throw new Error("Save Draft button not found");
  await save.onClick();
  return h.saveAppConfig.mock.calls.at(-1)?.[1];
}

describe("Builder page while Copilot answers", () => {
  beforeEach(() => {
    h.slots = [];
    h.saveAppConfig.mockReset().mockResolvedValue({ success: true });
  });

  it("keeps the page when the answer fails, and Save stores that page", async () => {
    const pill = render();
    const before = h.editorValue;
    expect(JSON.parse(before).pages[0].components).toHaveLength(3);

    pill.onStreamStart();
    render();
    expect(h.previewValue).toContain(PLACEHOLDER);

    pill.onStreamEnd(); // no onApply call: the request failed
    render();

    expect(h.editorValue).toBe(before);
    expect(h.previewValue).toBe(before);
    expect(await clickSave()).toBe(before);
  });

  it("keeps an app that has no page yet when the answer fails", () => {
    render();
    const before = JSON.stringify({ app: "Mine", pages: [], entities: { leads: { name: "string" } } });
    h.slots[h.slots.indexOf(h.editorValue)] = before;
    const pill = render();

    pill.onStreamStart();
    render();
    pill.onStreamEnd();
    render();

    expect(h.editorValue).toBe(before);
  });

  it("never saves the placeholder while the answer is still on its way", async () => {
    const pill = render();
    const before = h.editorValue;

    pill.onStreamStart();
    render();

    expect(await clickSave()).toBe(before);
  });

  it("still puts a good answer on the page", () => {
    const pill = render();
    const answer = [{ type: "Header", title: "Fleet" }];

    pill.onStreamStart();
    render();
    pill.onApply(answer, "Fleet");
    pill.onStreamEnd();
    render();

    expect(JSON.parse(h.editorValue)).toMatchObject({ app: "Fleet", pages: [{ components: answer }] });
    expect(h.previewValue).toBe(h.editorValue);
  });
});
