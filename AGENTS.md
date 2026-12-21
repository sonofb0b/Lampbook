# AGENTS.md

Project orientation brief for `Lampbook`. See `README.md` in the repo root
for the user-facing overview.

## 1. Purpose & Main User Flows
A **local AI roleplay/story engine**. Everything runs offline: a Go binary serves a vanilla-JS SPA that proxies to a local `llama.cpp` server. All user data is plain JSON on disk.

**Core flows:**
- **World Surfaces** → pick a Setting → a Premise → an Adventure (one full-page surface per level, floating crumb trail showing the flow, BACK buttons) → edit or play
- **Conjure a Story** (onboarding) → AI drafts the full hierarchy (setting→premise→adventure→cast→variables) with review-at-each-level → enter play
- **Play Stage** → send messages, stream AI replies, fork/delete/regenerate at any message, live variable HUD editing
- **Creative Library** → seven full-page surfaces (voice, directives, seed groups, opening samples, refinement steps, reference prose, slop profiles); the header Library button reopens the most recently visited section
- **Session Resume** → boot picks up last-used setting/premise/adventure from `ui-prefs.json`

## 2. Tech Stack
| Layer | Technology |
|---|---|
| **Backend** | Go 1.x (single `main.go`, no `go.mod`, no modules) |
| **Frontend** | Vanilla JS (ES modules, no framework, no build step) |
| **Styling** | CSS custom properties + per-theme CSS files |
| **Data** | Plain JSON files on disk (`project/data/`, created on first run, git-ignored) |
| **AI** | Local `llama.cpp` HTTP server (default `localhost:9931`, configurable in `data/config.json`) |
| **Package Manager** | None. Intentionally zero dependencies. |
| **Distribution** | One `go build` binary, one `data/` directory |

## 3. Architecture & Major Modules

**Backend** (`project/main.go`):
- `//go:embed web/*` — embeds all frontend into binary
- Static file server for `web/`
- JSON CRUD API handlers (settings, premises, adventures, characters, presets, custom ladders, creative-library, slop-profiles, ui-prefs, config), plus card import, uploads/generated images, optional image generation, and custom HTTP tools
- Transparent SSE proxy to `llama.cpp` `/v1/chat/completions`
- Path traversal guards (`safePath`), atomic writes (`atomicWriteFile`), file lock (`sync.Mutex`)

**Frontend modules** (`project/web/js/`):
- **`store.js`** — single state object + pub/sub bus. Panels never talk directly. Reference-counted `busyCount` for lock management.
- **`api.js`** — network-only. `AbortController` set for generation cancellation.
- **`chat.js`** — turn orchestration: `sendMessage`, `regenerateLastMessage`, `deleteMessage`, `branchAtMessage`, `deleteAdventure`. No DOM.
- **`prose-format.js`** — lightweight inline formatting for play prose (`*italic*`, `**bold**`, `***both***`, `~~strike~~`, `` `code` ``), preserving slop-highlight ranges.
- **`generate.js`** — AI generation pipeline. `buildGenerationPrompt` (pure), `generateFromPrompt`, `refineDraft`, `runRefinementPipeline`, `generateVariables`. Schema-constrained responses.
- **`context.js`** — system prompt assembly + variable merge chain.
- **`variables.js`** — merge layers, coerce types, resolve descriptors, delta updates.
- **`branch-graph.js`** — rebuild the story's real shape from the adventure summaries (`buildSpine`, `duplicatesOf`). Groups by message-history fingerprints, not `parent_file` (which nests regeneration chains); folds alternative versions of one beat into a single entry with a pager.
- **`ui/`** — all views. Each panel `initXPanel(container)` owns its DOM and subscribes to store. Notable: `modal.js` (stackable modals), `dialog.js`/`toast.js` (confirm/notify), `onboarding.js` (Conjure flow), `entity-editor.js` (editor drawer), `library-surface.js` (Creative Library surfaces + floating bottom section nav), `dom-lock.js` (busy lock UI).

## 4. Important Directories / Files

```
README.md                      # user-facing documentation
AGENTS.md                      # this brief
project/
  main.go                      # Go server: embed + API + proxy
  data/                        # User data, created on first run and git-ignored:
    settings/<id>.json         #   World definitions
    settings/<id>/premises/<id>.json
    settings/<id>/premises/<id>/adventures/<id>.json   # Scenes + transcript
    settings/<id>/premises/<id>/adventures/<id>~msgN~<tag>.json   # Branches
    characters/<id>.json       #   Reusable character definitions
    presets/<id>.json          #   Sampler presets
    ladders/<id>.json          #   Custom decision-ladder definitions (defaults live in code)
    creative-library.json      #   Voice/directives/seeds/openings/refinement/reference prose
    slop-profiles.json         #   Per-model slop profiles (detected + user-curated)
    uploads/                   #   Uploaded background & character reference images
    generated/                 #   Generated play scene & character images
    ui-prefs.json              #   Theme + last-played session + visuals + image gen + tools
    config.json                #   llama.cpp host/port + Lampbook bind port
  web/
    index.html                 # Shell: #appHeader, #settingsSurface, #premisesSurface, #adventuresSurface, #library* surfaces (7), #playSurface (#stageArt, #chatPanel, #stageExtras)
    css/base.css               # Structural design system (custom properties only)
    css/theme-*.css            # Per-theme tokens + chrome (amber-terminal, field-notes, grimoire, christmas)
    js/main.js                 # Boot sequence (dependency-ordered init)
    js/store.js                # State + pub/sub
    js/api.js                  # Network layer
    js/chat.js                 # Turn/branch logic + variable-check prompt builder
    js/generate.js             # AI generation + refinement
    js/context.js              # System prompt + variable chain
    js/variables.js            # Variable merge/coerce/descriptor logic
    js/branch-graph.js         # Story-tree reconstruction from message histories (adventures spine)
    js/ladder.js               # Decision-ladder facade: binds defs into rungs, digests, cast seeding
    js/ladder-engine.js        # Generic rung kinds, template language, sel/decisions/restore
    js/ladder-defaults.js      # The four immutable default ladders as plain data
    js/ladder-mature.js        # Built-in immutable mature/romance ladders (shown when mature mode is on)
    js/slop-profiles.js        # Slop-profile v2 detection (repetition, overuse, * templates, punctuation/grammar), mid-stream repair
    js/slop-probes.js          # Play-register probe scenes for initial slop profiling
    js/beat-ladder.js          # Play-time micro-ladder ("Vary beats" / "Keep beat") + client-side opening roll
    js/creative-library.js     # Voice/directives/seeds/openings/refinement/reference prose
    js/opening-samples.js      # Default curated openings seeded into the library
    js/theme.js                # Theme loading
    js/visuals.js              # Per-theme background image + play-stage scene background override
    js/weather.js              # Lightweight canvas weather overlay (rain/snow/fog/embers/storm)
    js/image-gen.js            # Optional play image gen config, split post-turn visual checks, generation helpers
    js/tools.js                # Opt-in native LLM tool calling (built-in + custom HTTP/table tools)
    js/card-import.js          # SillyTavern V1/V2/V3 card import pipeline (macros, verbatim split, prose reformat, save)
    js/prefs.js                # UI prefs helper
    js/resume.js               # Session tracking + restore
    js/samplers.js             # Sampler preset helpers
    js/id.js                   # ID generation (slug)
    js/ui/                     # All view modules
      nav-bar.js               # Header toolbar (World / Characters / Parameters / Images / Tools / Library)
      world-items.js           # Shared world-surface blocks: row builder, drawer factory, deletes, double-click tracker
      settings-surface.js      # World surface 1: pick a setting (Import card + Conjure + new)
      card-import-modal.js     # SillyTavern character card import modal (upload, configure, review/reformat)
      premises-surface.js      # World surface 2: pick a premise (BACK to settings)
      adventures-surface.js    # World surface 3: pick an adventure, branch tree (BACK to premises; owns editCurrentAdventure)
      crumb-bar.js             # Floating breadcrumb trail over the three world surfaces
      entity-editor.js         # Shared setting/premise/adventure editor form
      ladder-modal.js          # Decision-ladder wizard (picker + per-rung prompt transparency)
      ladder-editor.js         # Custom-ladder editor: duplicate, edit, reorder, save, delete
      onboarding.js            # "Conjure a story" flow (desire, voice, directives, seeds)
      chat-panel.js            # Play stage: transcript, variable HUD, composer, prompt/context viewer
      character-panel.js       # Characters library modal and editor
      character-extend.js      # Premise player/companion extension orchestration
      creative-library-panel.js # Creative Library section contents (one init per section)
      slop-panel.js            # Slop Profiles library section UI
      slop-probe-modal.js      # Interactive play-register probe modal
      library-surface.js       # Creative Library surfaces: per-section page shell + floating bottom section nav
      params-panel.js          # Sampler parameters panel
      image-gen-panel.js       # Images modal: backend setup, cutout settings, auto-gen toggles
      tools-panel.js           # Tools modal: opt-in native LLM tool calling + custom tools editor
      stage-art.js             # Play stage art pane, scene background/weather sync, manual 3-option image drawer
      visuals-panel.js         # Background image + opacity customization
      theme-switcher.js        # Theme dropdown
      theme-extras.js          # Theme extras registration and mounting
      burn-transition.js       # Grimoire's burning-page surface transition (canvas-drawn)
      christmas-transition.js  # Christmas surface transition (frost + snowfall gust, canvas-drawn)
      modal.js                 # Stackable modal
      panel-modal.js           # Wraps an initXPanel() in a titled modal
      dialog.js                # Promise-based confirm dialog
      toast.js                 # Toast notifications
      dom-lock.js              # Disable controls while busy
      preview.js               # Live streaming-token preview (modal side dock, or fixed pane on surfaces)
      variable-editor.js       # Editable variable list (all entity editors)
      icons.js                 # Inline SVG icon set
      header-toggle.js         # Header collapse toggle
    js/ui/extras/              # Theme extras (field-map, sysmon)
```

## 5. Entry Points & Data/Request Flow

**Entry points:**
- Server: `project/main.go` → `main()` — loads `data/config.json` (creating it with defaults if missing), mounts routes, starts HTTP on configured `bind_port` (default `:8000`); proxies to configured `llama_host`/`llama_port` (default `localhost:9931`)
- Client: `project/web/js/main.js` — initNavBar → initVisualsEntry / initHeaderToggle → initThemeSwitcher → world surfaces → library sections → initCrumbBar / initLibraryNav → initChatPanel → initStageArtPane → theme extras → loadTheme + loadCreativeLibrary + loadSlopProfiles → initSessionTracking → restoreLastSession (boot splash drops once restore settles)

**Request flow (e.g., sending a message):**
1. User types → `chat-panel.js` (DOM) → `chat.js` `sendMessage()`
2. `sendMessage()` appends user msg, calls `streamAssistantReply()`
3. `streamAssistantReply()` builds system prompt via `context.js`, calls `api.streamChat()`
4. `api.js` POSTs to `/api/chat/stream` → Go server proxies to `llama.cpp:9931/v1/chat/completions` with SSE passthrough
5. Tokens streamed back → `onDelta` fires → chat-panel patches per-token (not full re-render)
6. After reply: variable check via schema-constrained non-streaming call, then `api.saveAdventure()` writes JSON to disk

**Branch flow:**
1. User forks at message → `chat.js` `branchAtMessage()`
2. Creates new `Adventure` with subset of messages, `isBranch: true`, `parentFile` pointer
3. Saves via `api.saveAdventure(..., true)` → Go composes chained filename: `<parent>~msg<N>~<tag>.json`
4. Old adventure untouched on disk. Client switches to new branch.

## 6. Build / Run Commands

```bash
# Run (requires llama.cpp server at configured host/port, default localhost:9931)
cd project
go run main.go
# → app at http://localhost:8000

# Build
cd project
go build -o ../lampbook main.go
```

## 7. Conventions & Patterns

- **No framework, no build step** — every file is self-contained, no transpilation
- **ES modules** — import/export everywhere, zero bundler
- **Store is the single source of truth** — panels subscribe via `on(event, cb)`, never reach into each other
- **Immutable-ish branches** — nothing is ever deleted on disk. Fork/delete/regenerate create new adventure files with parent pointers plus a `branch_kind` (`swipe`/`fork`/`edit`/`delete`). Parent pointers are provenance, never the tree shape.
- **Schema-constrained AI responses** — `response_format: { json_schema }` for all generation; `safeParse()` with fallback for non-cooperative models
- **Atomic writes** — `write .tmp → rename` with a global `sync.Mutex` to prevent corruption
- **Path traversal guards** — `safePath()` prefix-checks + `isValidID()` regex for new IDs
- **Theme system** — `base.css` (tokens/structure) + `theme-*.css` (tokens + chrome); current themes: `amber-terminal`, `field-notes`, `grimoire`, `christmas`. Extras are pluggable via `registerThemeExtra(themeId, factory)` (extras: `field-map.js`, `sysmon.js`). `burn-transition.js` and `christmas-transition.js` draw their themes' surface transitions live on canvas (no image assets).
- **Reference-counted lock** — `pushBusy()/popBusy()` nesting protects against premature unlock during nested generation calls
- **Prompt assembly is pure** — `buildGenerationPrompt()` is testable in isolation; the modal shows and lets users edit the actual prompt text

## 8. Prompt & Content Guidelines

- One of the primary purposes of the program is to remove "slop": LLM writing cliches in structure, word choice, pacing, plot, and ideas.
- Whenever you create or edit a prompt, show what changed.
- Avoid hard-coded examples in prompts — a model may latch on to a pattern and it can influence the output in unexpected ways.
- Avoid AI-isms when writing prompt text.
- Read the code and understand how something works before changing it; ask for clarification when needed.
- The user is the final judge of whether generated output is acceptable.
