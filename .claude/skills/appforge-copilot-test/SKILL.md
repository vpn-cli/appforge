---
name: appforge-copilot-test
description: Test the AppForge builder copilot end to end (generate a page, then a follow-up edit) on the deployed site or locally, with Playwright or Claude in Chrome. Use after copilot, prompt, registry or builder changes, or when asked to test the copilot.
---

# AppForge copilot test

Checks that the copilot turns prompts into registry JSON that renders, and that follow-up prompts edit the page instead of replacing it.

## Where to test

- **Deployed (preferred):** https://appforge-studios.vercel.app/builder/demo?copilot=open
  Works signed out (guest copilot quota applies: keep it to roughly 6 prompts per run).
  If your shell's network can't reach the host, drive the user's Chrome with Claude in Chrome instead.
- **Local:** `npm ci --legacy-peer-deps`, then `npm run dev` with `.env.local` holding
  `GROQ_API_KEY` or `GEMINI_API_KEY`, Clerk dev keys and `DEV_AUTH_BYPASS=true`.
  Open http://localhost:3000/builder/demo (use `localhost`, not `127.0.0.1`, or HMR and hydration break).
  Without real Clerk keys, add cookies `__clerk_db_jwt=dvb_fake` and `__client_uat=0` to skip the dev handshake redirect.

## Useful handles

- Copilot pill: button "Open Copilot chat"; panel input: textbox "Ask Copilot to generate or modify components…";
  close: button "Collapse Copilot" or Escape. Theme: "Toggle theme". Viewports: "Desktop/Tablet/Mobile viewport".
- Current config (Monaco): `JSON.parse(window.monaco.editor.getModels()[0].getValue()).pages[0].components`
- Validation log header shows "No issues" or a warning count; invalid nodes render "Invalid Component Spec" boxes.
- Copilot requests: POST `/api/copilot` with `{ prompt, currentComponents }`. Patch `window.fetch` to capture bodies.

## Standard run

1. **Dashboard:** "Build an e-commerce sales dashboard with revenue, orders, conversion rate and refund rate KPIs, and a table of recent orders with status"
   Expect Header, Grid of 4 Statistic (each with a trend chip such as +8%, using `trend.value`), DataTable with coloured status badges.
2. **Cards + buttons:** "Replace everything with a pricing page: a header, then a 3-column grid of Cards for Starter, Pro and Enterprise plans, each card with the price as subtitle and a Choose plan button"
   Expect `columns: 3` (a number), three Cards with ButtonAction, no fallback box.
3. **Follow-up edit:** snapshot the components, then "Add a Log new deal button below the table" (or "add charts below the pricing cards").
   Expect the earlier components unchanged (compare JSON of each old index) and the new ones after them.
   Report any rewritten values (e.g. a price changing) as drift.
4. **Looks:** toggle light/dark and mobile viewport on the last page; open/close the copilot pill and check the label never stretches.
5. Collect console errors (`pageerror`, console `error`). Ignore Clerk/Monaco CDN failures in a sandbox without network.

## Playwright skeleton (Python)

```python
from playwright.sync_api import sync_playwright
import json, sys
url = sys.argv[1]  # e.g. https://appforge-studios.vercel.app/builder/demo?copilot=open
errors = []
with sync_playwright() as p:
    b = p.chromium.launch()
    page = b.new_page(viewport={"width": 1456, "height": 829})
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: m.type == "error" and errors.append(m.text))
    page.goto(url, wait_until="domcontentloaded")
    box = page.get_by_placeholder("Ask Copilot to generate or modify components…")
    if not box.is_visible():
        page.get_by_role("button", name="Open Copilot chat").click()
    def ask(prompt, shot):
        n = page.get_by_text("Components compiled and applied").count()
        box.fill(prompt); box.press("Enter")
        page.wait_for_function(f"document.body.innerText.split('Components compiled and applied').length - 1 > {n}", timeout=60000)
        page.screenshot(path=shot, full_page=True)
        return page.evaluate("JSON.parse(window.monaco.editor.getModels()[0].getValue()).pages[0].components")
    first = ask("Replace everything with a pricing page: ...", "1-page.png")
    after = ask("Add a Log new deal button below the cards", "2-edit.png")
    kept = all(json.dumps(a, sort_keys=True) == json.dumps(b2, sort_keys=True) for a, b2 in zip(first, after))
    print("kept existing:", kept, "| added:", [c["type"] for c in after[len(first):]])
    b.close()
print("\n".join(errors) or "no console errors")
```

## Report

Lead with pass/fail per step, attach screenshots, and name the file and line for any renderer or schema bug
(renderers in `registry/components/`, schemas in `lib/validation.ts`, prompt in `lib/copilot-prompt.ts`,
edit context in `lib/copilot-context.ts`).
