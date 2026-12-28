# Webspinner repository instructions

Webspinner is the Node.js runtime that loads WBOL, renders portals, executes
connectors, and enforces access control. Spin the Web Studio is a built-in
webbaselet in this repository; its editing and preview behavior is part of the
runtime. Start with [README.md](README.md),
[Architecture](wiki/Architecture.md), [Workflow](wiki/Workflow.md),
[Security](wiki/Security.md), [SECURITY.md](SECURITY.md), and the relevant
deployment documentation.

- Treat the `schemas` repository's WBOL XSD and the book's WBOL/WBPL/WBLL
  chapters as their respective authorities. Webspinner documentation and code
  define implemented runtime behavior; identify version differences rather
  than silently treating planned behavior as implemented.
- `webspinner/webbaselets` contains project-managed Common and Studio modules.
  The separate `webbaselets` repository contains reusable domain modules.
  Consult the central [dependency map](https://github.com/spintheweb/project/blob/main/architecture/dependencies.md)
  before changing cross-repository interfaces.
- Keep connector credentials in server configuration. Enforce role-based
  visibility and authorization server-side; client UI, iframe separation, and
  AI instructions are not security boundaries. Follow the runtime
  [security documentation](wiki/Security.md).
- Studio assistant requests are optional and proposal-based. Preserve
  developer review before applying generated WBOL, layouts, or queries. Do
  not expose credentials or unredacted live records to an assistant.
- Preserve the documented Node.js and WBOL compatibility expectations. When
  ordering sectioned contents by `sequence` (e.g., in `stwPage.js` or
  `stwWebSocket.js`), compare numerically (`"2"` before `"10"`) and preserve
  first-seen section order.
- Keep `stwScripts/stwClient.js` strictly generic: never add webbase- or
  webbaselet-specific code, and never modify `stwClient.js` when developing
  WBOL fragments. Rebuild `public/scripts/stwClient.js` via
  `npm run build:client` (or `npm run dev:tasks`) after editing it. Keep Studio `modal`/`modeless` dialogs (`/stws/...`) mounted
  directly on `window.top.document`, separate from portal dialogs which mount
  on their own `document` (or preview iframe when `stwIsEmbedded`). Preserve
  the in-dialog button refresh semantics documented in
  [Workflow](wiki/Workflow.md) (query and mutation actions targeting the dialog
  or an existing content `<article>` refresh in place via WebSocket `PATCH`
  without reloading the host page or forcing the dialog closed).
- When authoring built-in WBOL/WBLL (`stwCommon.wbol`, `stwStudio.wbol`):
  keep `<query>` commands data-only (no `@@stwlanguage` branching or HTML
  markup), put localized labels/markup in `<layout><text xml:lang="...">`,
  keep JS minimal (no DOM/HTML injection or JS localization), preserve native
  STW CSS/UX, omit redundant `header`/`caption` inside `tabs` panels, and
  assign distinct integer `sequence` parts to siblings that should render
  together (same integer part forms an RBV-only exclusive fallback group).
- For runtime changes, run `npm test`; use `npm run build:client` or
  `npm run dev:tasks` when the affected client assets or schema synchronization
  require them. Do not claim checks that were not run.

For cross-repository principles and decision approval, explicitly consult the
central [AGENTS.md](https://github.com/spintheweb/project/blob/main/AGENTS.md)
and its linked decision workflow; those instructions are not automatically
inherited by this repository. Do not implement architectural changes without
an accepted central ADR, or commit/push without separate requester approval.
