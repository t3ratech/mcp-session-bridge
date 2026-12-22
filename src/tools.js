/**
 * The tool surface. Names are `session_*` on the outside and map onto the T3rnel
 * Browser extension's `browser_*` tools on the inside; the extension executes them
 * against the user's own already-signed-in tabs.
 *
 * The bridge itself is free and holds no licence of its own. Where a tool is part of
 * the extension's Pro tier, the extension is the thing that says so — the refusal
 * comes back through the relay unchanged, so there is one gate rather than two that
 * can disagree.
 */

export const SUPPORTED_MCP_CLIENTS =
  "Claude Code/Desktop, Cursor, VS Code, Windsurf, Antigravity, IntelliJ, Codex, Grok Build, Kimi Code/Desktop, JCode, Cline, OpenCode, Continue.dev, KiloCode, Roo Code, Aider, OpenClaw, Hermes, OpenFang and any MCP client";

export const TOOL_DEFINITIONS = [
  {
    name: "session_install",
    annotations: {
      title: "Installation instructions",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    description:
      "Return setup instructions for the T3rnel Browser extension and for the free standalone automation browser. Needs no browser and no licence, so it is the one tool that always answers — call it when another tool reports the extension is missing. Returns installation steps as text.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "session_read_url",
    annotations: {
      title: "Read a public URL as Markdown",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    description:
      "Fetch a public web page and return it as Markdown, without opening a tab. Asks the site for text/markdown first and converts its HTML otherwise, so a page costs a fraction of the tokens of session_snapshot or session_read_page. Reads what a signed-out visitor sees: for a page behind a login use session_navigate then session_dom_compress. Refuses non-http(s) URLs, URLs carrying credentials, and any address that is not on the public internet (loopback, private ranges, cloud metadata), at connect time and on every redirect; reads at most 2 MB, then returns the first maxChars characters (default 30000). Returns text starting with url, source (served as markdown, converted from html, or served as another text type) and chars, then the Markdown. outline returns only the headings; filter returns only the sections whose heading contains the text; llmsTxt reads the site's /llms.txt index instead.",
    inputSchema: {
      type: "object",
      required: ["url"],
      properties: {
        url: { type: "string", format: "uri", examples: ["https://docs.example.com/guide"], description: "Absolute http(s) URL of a public page" },
        outline: { type: "boolean", default: false, description: "Return only the page's headings, indented by level" },
        filter: { type: "string", minLength: 1, description: "Return only the sections whose heading contains this text, case-insensitively" },
        llmsTxt: { type: "boolean", default: false, description: "Read the site's /llms.txt instead of the URL's own page" },
        maxChars: { type: "integer", minimum: 1, maximum: 200000, default: 30000, description: "Characters of Markdown to return (default 30000)" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "session_health",
    annotations: {
      title: "Session health check",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    description:
      "Report which transport is live and what it can do. Call this first when another tool fails unexpectedly: it separates 'the extension is not running' from 'this browser does not implement that API', which produce very different fixes. Returns {ok, mode, browser, profileDir} in standalone mode, and the connection state plus the available browser APIs when the extension is attached.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "session_list_tabs",
    annotations: {
      title: "List open tabs",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    description:
      "List every open tab. Returns an array of {id, title, url}. The ids are what every other tool's optional tabId argument accepts; omit tabId and a tool acts on the active tab, which is rarely what you want once you have opened tabs of your own.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    /**
     * Named `session_close_tab` so the automatic prefix swap reaches the extension's
     * `browser_close_tab`. The tool surface is otherwise complete for the browsing
     * lifecycle: open, navigate, read, interact, record — and, until now, never close,
     * which left an agent opening tabs it had no way to tidy up.
     */
    name: "session_close_tab",
    annotations: {
      title: "Close a tab",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
    requiresExtension: true,
    description:
      "Close a tab, named explicitly by its id from session_list_tabs. Returns {closed, tabId}. Unlike every other tool here, tabId is required and there is no active-tab default: closing a tab is not undoable, and the active tab is the one the user is looking at. Requires the T3rnel Browser extension; the standalone browser refuses it by name.",
    inputSchema: {
      type: "object",
      // Required, because the extension's handler reads it with `readRequiredNumber` and
      // throws when it is absent. Declaring it optional and promising an active-tab default
      // meant a caller that omitted it got "missing required browser arg: tabId" back from
      // deep inside the extension, for a default this tool never had.
      required: ["tabId"],
      properties: {
        tabId: { type: "integer", description: "Tab to close, from session_list_tabs" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "session_navigate",
    annotations: {
      title: "Navigate a tab",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    description:
      "Navigate a tab to a URL inside the user's authenticated session, so pages behind a login load as themselves rather than as a signed-out visitor. Reuses the active tab unless newTab is true. Returns {navigated} with the requested URL, and newTab when a tab was created. It returns once navigation is dispatched, not once the page has settled — follow it with session_wait before reading.",
    inputSchema: {
      type: "object",
      required: ["url"],
      properties: {
        url: { type: "string", format: "uri", examples: ["https://github.com/notifications"], description: "Absolute URL to navigate to, including the scheme" },
        tabId: { type: "integer", description: "Tab id from session_list_tabs; uses the active tab when omitted" },
        newTab: { type: "boolean", default: false, description: "Open in a new tab instead of reusing the active tab (default false)" },
        background: { type: "boolean", default: false, description: "Do not focus the tab — open/update it in the background so automation does not steal the user's foreground tab (default false)" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "session_snapshot",
    annotations: {
      title: "Snapshot interactive elements",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    description:
      "Capture a semantic map of a page for deciding what to act on. With the extension connected it returns one compact line per element — role, name, and an @eN ref — and with format json (always, in the standalone browser) {url, title, elements}, where each element is {ref, tag, text}. Either way ref is an @eN handle that session_click, session_fill, session_type, session_select and session_press all accept in place of a CSS selector. Prefer this over session_read_page when the goal is to interact rather than to read: it lists only elements a user could actually operate. Skips zero-size and hidden elements, caps each label at 120 characters, and stops at 200 elements.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "integer", description: "Tab to snapshot; uses the active tab when omitted" },
        format: {
          type: "string",
          enum: ["compact", "json"],
          description: "With the T3rnel Browser extension connected: compact (default) is one short line per element, about a tenth of the tokens; json is the structured form with selectors. The standalone browser always returns json.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "session_read_page",
    annotations: {
      title: "Read page text",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    description:
      "Read a page's visible text, as rendered in the user's authenticated session. Returns {url, title, text, truncated}; text is the body's rendered innerText capped at 50,000 characters, and truncated is true when the page was longer. Prefer this over session_snapshot when the goal is to read or summarise; prefer session_snapshot when the goal is to interact.",
    inputSchema: {
      type: "object",
      properties: { tabId: { type: "integer", description: "Tab to read; uses the active tab when omitted" } },
      additionalProperties: false,
    },
  },
  {
    name: "session_click",
    annotations: {
      title: "Click an element",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    },
    description:
      "Click an element, by CSS selector or by an @eN ref from session_snapshot. Scrolls the element into view and dispatches a real mouse press and release at its centre, so handlers that ignore synthetic events still fire. Returns {clicked} naming what was targeted. Fails with 'Element not found' rather than clicking something else when nothing matches.",
    inputSchema: {
      type: "object",
      requireOneOf: ["selector", "ref"],
      properties: {
        selector: { type: "string", description: "CSS selector for the element to click; pass ref instead to use a handle from session_snapshot" },
        ref: { type: "string", pattern: "^@?e\\d+$", examples: ["@e12"], description: "A ref from session_snapshot, such as @e12, used instead of selector" },
        tabId: { type: "integer", description: "Tab to act on; uses the active tab when omitted" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "session_fill",
    annotations: {
      title: "Fill a form field",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    description:
      "Set a form field's value in one step — input, textarea, or a rich-text editor such as ProseMirror, Lexical or Slate. Writes through the native value setter and then fires input and change, which is what React and Vue listen for. Returns {filled} naming the field. Use session_type instead when a field only reacts to real keystrokes, and session_select for a dropdown.",
    inputSchema: {
      type: "object",
      required: ["value"],
      requireOneOf: ["selector", "ref"],
      properties: {
        selector: { type: "string", description: "CSS selector for the field to fill; pass ref instead to use a handle from session_snapshot" },
        ref: { type: "string", pattern: "^@?e\\d+$", examples: ["@e12"], description: "A ref from session_snapshot, such as @e12, used instead of selector" },
        value: { type: "string", description: "Text to place in the field, replacing whatever is there" },
        tabId: { type: "integer", description: "Tab to act on; uses the active tab when omitted" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "session_type",
    annotations: {
      title: "Type text",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    description:
      "Type text one character at a time, firing the key events a real keyboard would. Use this instead of session_fill when a field only reacts to keystrokes — search boxes with live suggestions, autocompletes, and inputs with per-character validation. Returns {typed} with the number of characters sent. Slower than session_fill, so reach for it only when session_fill leaves the page unchanged.",
    inputSchema: {
      type: "object",
      required: ["text"],
      requireOneOf: ["selector", "ref"],
      properties: {
        selector: { type: "string", description: "CSS selector for the field to type into; pass ref instead to use a handle from session_snapshot" },
        ref: { type: "string", pattern: "^@?e\\d+$", examples: ["@e12"], description: "A ref from session_snapshot, such as @e12, used instead of selector" },
        text: { type: "string", description: "Text to type, one character at a time" },
        tabId: { type: "integer", description: "Tab to act on; uses the active tab when omitted" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "session_select",
    annotations: {
      title: "Choose a dropdown option",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    description:
      "Choose an option in a <select> dropdown, by value, by visible text, or by index. Filling a select as though it were a text field does nothing — the native value setter belongs to HTMLInputElement and has no effect here — which is the silent failure this tool exists to prevent. Matches value first, then exact visible text, then a substring, then index. Returns {selected, value, text} for the chosen option, and on no match fails with the available options listed.",
    inputSchema: {
      type: "object",
      requireOneOf: ["selector", "ref"],
      properties: {
        selector: { type: "string", description: "CSS selector for the <select>; pass ref instead to use a handle from session_snapshot" },
        ref: { type: "string", pattern: "^@?e\\d+$", examples: ["@e12"], description: "A ref from session_snapshot, such as @e12, used instead of selector" },
        value: { type: "string", description: "Option value to choose; tried first" },
        text: { type: "string", description: "Visible option text to choose; matched exactly first, then by substring" },
        index: { type: "integer", description: "Zero-based option index to choose; tried last" },
        tabId: { type: "integer", description: "Tab to act on; uses the active tab when omitted" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "session_press",
    annotations: {
      title: "Press a key",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    },
    description:
      "Press a single keyboard key on the focused element, or on a named element after focusing it. Use it to submit a form with Enter, dismiss a dialog with Escape, or walk a suggestion list with ArrowDown. Returns {pressed} naming the key. Supported keys are Enter, Tab, Escape, Backspace, Delete, ArrowUp, ArrowDown, ArrowLeft, ArrowRight, Home, End, PageUp, PageDown and Space; anything else fails with the supported list rather than doing nothing.",
    inputSchema: {
      type: "object",
      required: ["key"],
      properties: {
        key: { type: "string", description: "One of Enter, Tab, Escape, Backspace, Delete, ArrowUp, ArrowDown, ArrowLeft, ArrowRight, Home, End, PageUp, PageDown, Space" },
        selector: { type: "string", description: "CSS selector for the element to press the key on; uses the focused element when omitted" },
        ref: { type: "string", pattern: "^@?e\\d+$", examples: ["@e12"], description: "A ref from session_snapshot, such as @e12, used instead of selector" },
        tabId: { type: "integer", description: "Tab to act on; uses the active tab when omitted" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "session_evaluate",
    annotations: {
      title: "Evaluate JavaScript",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    },
    description:
      "Run JavaScript in the page's own context and return its completion value. Use it for what the other tools do not cover — reading computed styles, walking a data structure the page holds, or checking a condition too specific for session_wait. Objects come back as formatted JSON, strings as themselves, and an expression with no value as \"undefined\". End the code with the expression you want back; a trailing statement returns nothing useful.",
    inputSchema: {
      type: "object",
      required: ["code"],
      properties: {
        code: { type: "string", description: "JavaScript to run in the page's own context. Its completion value is returned, so end with the expression you want back" },
        tabId: { type: "integer", description: "Tab to run in; uses the active tab when omitted" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "session_webmcp_list",
    annotations: {
      title: "List page WebMCP tools",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    description:
      "List the WebMCP tools the current page exposes to agents through document.modelContext.getTools() — the structured interface a WebMCP-enabled site offers instead of DOM scraping. Returns {supported, tools:[{name,description,inputSchema}]}; supported:false means this browser or page has no WebMCP, so fall back to session_snapshot plus click/fill actuation. Works in both extension and standalone mode.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "integer", description: "Tab to inspect; uses the active tab when omitted" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "session_webmcp_call",
    annotations: {
      title: "Call a page WebMCP tool",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    },
    description:
      "Invoke a WebMCP tool the page registered with document.modelContext.registerTool. Run session_webmcp_list first to discover names and input schemas, then pass arguments matching that schema. The page decides what the tool does — it can submit forms, spend money or delete data — so treat it with the same care as session_evaluate. Works in both extension and standalone mode.",
    inputSchema: {
      type: "object",
      required: ["name"],
      properties: {
        name: { type: "string", description: "Name of the WebMCP tool as listed by session_webmcp_list" },
        arguments: { type: "object", description: "Arguments object matching the tool's inputSchema; omit or pass {} when the tool takes none" },
        tabId: { type: "integer", description: "Tab to act on; uses the active tab when omitted" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "session_screenshot",
    annotations: {
      title: "Capture the viewport",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    description:
      "Capture what is currently on screen in a tab. Returns a data: URL holding a base64 PNG or JPEG. This is the visible viewport only — it does not scroll or stitch, so a long page needs the extension's full-page capture instead.",
    inputSchema: {
      type: "object",
      properties: {
        format: { type: "string", enum: ["png", "jpeg"], default: "png", description: "png (default, lossless) or jpeg (smaller, and the only format quality applies to)" },
        quality: { type: "integer", minimum: 0, maximum: 100, description: "JPEG quality from 0 to 100; ignored for png" },
        windowId: { type: "integer", description: "Window to capture from; uses the current window when omitted" },
        // Always honoured by the extension, never advertised — so the boundary rejected
        // it and a caller working in one specific tab could only capture the active one.
        tabId: { type: "integer", description: "Tab to capture; uses the active tab when omitted" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "session_wait",
    annotations: {
      title: "Wait for a condition",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    description:
      "Block until a page reaches a known state, so the next tool acts on a settled page rather than a half-loaded one. Waits for the load event, for the URL to contain a string, or for a selector to appear. Returns as soon as the condition holds — {condition, waited} for load, {condition, url} for url, {condition, found} for selector — and fails at the timeout with a named error rather than hanging the client. Polls every 200ms; the default timeout is 10000ms.",
    inputSchema: {
      type: "object",
      required: ["condition"],
      properties: {
        condition: { type: "string", enum: ["load", "url", "selector"], description: "What to wait for: load (the load event), url (value appears in the URL), or selector (element appears)" },
        value: { type: "string", description: "URL substring or CSS selector to wait for; required for the url and selector conditions" },
        timeoutMs: { type: "integer", minimum: 1, default: 10000, description: "Maximum wait in milliseconds (default 10000)" },
        tabId: { type: "integer", description: "Tab to wait on; uses the active tab when omitted" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "session_login",
    annotations: {
      title: "Fill stored credentials",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    requiresExtension: true,
    description:
      "Decrypt stored credentials for a domain and fill them into the page's sign-in form. Requires the T3rnel Browser extension with Pro, because the encrypted vault lives in the extension; the refusal comes from the extension rather than from this bridge, so there is one gate rather than two that can disagree. The standalone browser has no vault — sign in once by hand in its profile instead, and the session persists.",
    inputSchema: {
      type: "object",
      required: ["domain"],
      properties: {
        domain: { type: "string", examples: ["github.com"], description: "Domain the credentials are saved for, such as \"github.com\"" },
        tabId: { type: "integer", description: "Tab holding the sign-in form; uses the active tab when omitted" },
        submit: { type: "boolean", description: "Ignored; kept so older callers do not break" },
        masterPassword: { type: "string", description: "Passphrase that unlocks the extension's vault. Never log or persist it" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "session_store_login",
    annotations: {
      title: "Store credentials",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    requiresExtension: true,
    description:
      "Encrypt credentials for a domain and store them in the extension's vault, for session_login to use later. Requires the T3rnel Browser extension with Pro. The password is never returned by this or any other tool, and never appears in a listing or an error.",
    inputSchema: {
      type: "object",
      required: ["domain", "username", "password"],
      properties: {
        domain: { type: "string", description: "Domain the credentials belong to, such as \"github.com\"" },
        username: { type: "string", description: "Username or email to store" },
        password: { type: "string", description: "Password to encrypt and store. It is never returned by any tool" },
        masterPassword: { type: "string", description: "Passphrase that unlocks the extension's vault. Never log or persist it" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "session_record_start",
    annotations: {
      title: "Start recording",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    requiresExtension: true,
    description:
      "Begin recording what happens in a tab: clicks, scrolls, keystrokes, form fills, selections and navigations, each with a timestamp. Returns {recording, sessionId, tabId} — keep the sessionId, since every other recording tool needs it. Requires the T3rnel Browser extension. Recording stops on its own if the tab closes or after four hours.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "integer", description: "Tab to record; uses the active tab when omitted" },
        sessionId: { type: "string", description: "Recording session id; one is generated when omitted" },
        maxEvents: { type: "integer", minimum: 1, default: 10000, description: "Maximum events to keep, oldest dropped first (default 10000)" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "session_record_stop",
    annotations: {
      title: "Stop recording",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    requiresExtension: true,
    description:
      "Stop a recording and return {recording, sessionId, eventCount, durationMs}. The events themselves are read separately with session_record_events, so this is cheap to call on a long recording. Requires the T3rnel Browser extension. With several recordings active, sessionId is required and the error names how many are running.",
    inputSchema: {
      type: "object",
      properties: {
        sessionId: { type: "string", description: "Session to stop; required only when more than one recording is active" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "session_record_list",
    annotations: {
      title: "List recordings",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    requiresExtension: true,
    description:
      "List every recording, running or finished, so a caller can find the id that session_record_events and session_record_replay need. Returns {sessions}, each entry being {id, tabId, active, startedAt, stoppedAt, stoppedReason, eventCount, durationMs}. Requires the T3rnel Browser extension.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "session_record_events",
    annotations: {
      title: "Read recorded events",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    requiresExtension: true,
    description:
      "Fetch the captured events of a recording, in the order they happened. Returns {events, count}, where count is the total held for the session and events is one page of {type, timestamp, tabId, data}; type is one of click, scroll, keypress, input, navigation, focus, select or resize. Page through long recordings with limit and offset rather than reading them whole, since a session can hold tens of thousands of events. Requires the T3rnel Browser extension.",
    inputSchema: {
      type: "object",
      required: ["sessionId"],
      properties: {
        sessionId: { type: "string", description: "Recording session to read, from session_record_list" },
        limit: { type: "integer", minimum: 1, default: 100, description: "Maximum events to return in this page (default 100)" },
        offset: { type: "integer", minimum: 0, default: 0, description: "Number of events to skip, for paging through a long recording (default 0)" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "session_record_replay",
    annotations: {
      title: "Replay a recording",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    },
    requiresExtension: true,
    description:
      "Replay a stopped recording in its original tab, reproducing the recorded interactions in order. Returns {sessionId, totalEvents, replayedEvents, failedEvents, errors}, so a partial replay reports which steps failed instead of appearing to succeed. The tab must still be open. This acts on the live page and its effects are real — it will re-send messages, re-submit forms and re-spend money — so the extension classifies it high risk and gates it behind an approval prompt. Requires the T3rnel Browser extension.",
    inputSchema: {
      type: "object",
      required: ["sessionId"],
      properties: {
        sessionId: { type: "string", description: "Stopped recording session to replay, from session_record_list" },
        speed: { type: "number", exclusiveMinimum: 0, default: 1, description: "Replay speed multiplier; 1 is the recorded pace, 2 is twice as fast (default 1)" },
      },
      additionalProperties: false,
    },
  },
  // ------------------------------------------------------------------
  // Emulation & environment controls. These have no `requiresExtension`
  // flag: standalone mode implements every one of them directly over CDP
  // (Emulation.*, Network.*), which is exactly what the T3rnel Browser
  // extension does internally for its browser_* twins. When the
  // extension grows matching tools the same session_* names reach them
  // unchanged.
  // ------------------------------------------------------------------
  {
    name: "session_set_viewport",
    annotations: {
      title: "Set viewport and device metrics",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    description:
      "Override the page viewport via CDP Emulation.setDeviceMetricsOverride: width, height, device pixel ratio and mobile flag (which also enables touch emulation). Pass mobile=false and omit deviceScaleFactor to return to the real window size. Affects layout, media queries and touch behaviour for subsequent navigations and snapshots.",
    inputSchema: {
      type: "object",
      required: ["width", "height"],
      properties: {
        width: { type: "integer", minimum: 1, description: "Viewport width in CSS pixels" },
        height: { type: "integer", minimum: 1, description: "Viewport height in CSS pixels" },
        deviceScaleFactor: { type: "number", exclusiveMinimum: 0, description: "Device pixel ratio; omit to keep the display's own" },
        mobile: { type: "boolean", description: "Emulate a mobile viewport (also enables touch); default false" },
        tabId: { type: "integer", description: "Tab to emulate; uses the active tab when omitted" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "session_set_geolocation",
    annotations: {
      title: "Set geolocation",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    description:
      "Override the page's geolocation via CDP: grants the geolocation permission for the session and sets Emulation.setGeolocationOverride. Pass enable=false to clear the override and revoke the grant. Coordinates are WGS84 decimal degrees.",
    inputSchema: {
      type: "object",
      properties: {
        enable: { type: "boolean", default: true, description: "false clears the override" },
        latitude: { type: "number", minimum: -90, maximum: 90, description: "Latitude in decimal degrees" },
        longitude: { type: "number", minimum: -180, maximum: 180, description: "Longitude in decimal degrees" },
        accuracy: { type: "number", exclusiveMinimum: 0, description: "Horizontal accuracy in metres (default 150)" },
        tabId: { type: "integer", description: "Tab to emulate; uses the active tab when omitted" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "session_set_network_condition",
    annotations: {
      title: "Set network conditions",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    description:
      "Emulate network speed and reliability via CDP Network.emulateNetworkConditions. profile is one of: offline, slow-3g, fast-3g, 4g, none (unlimited). Custom latencyMs/throughputKbps/downstreamKbps/upstreamKbps values override the named profile when given.",
    inputSchema: {
      type: "object",
      properties: {
        profile: { type: "string", enum: ["offline", "slow-3g", "fast-3g", "4g", "none"], description: "Named condition preset (default none)" },
        latencyMs: { type: "number", minimum: 0, description: "Round-trip latency in milliseconds" },
        throughputKbps: { type: "number", exclusiveMinimum: 0, description: "Throughput in kilobits per second (both directions)" },
        offline: { type: "boolean", description: "Force offline mode regardless of profile" },
        tabId: { type: "integer", description: "Tab to emulate; uses the active tab when omitted" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "session_set_extra_headers",
    annotations: {
      title: "Set extra HTTP headers",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    description:
      "Inject HTTP headers on every request the tab makes, via CDP Network.setExtraHTTPHeaders — the mechanism browser extensions and test harnesses use to simulate personas. Headers persist until replaced or cleared with session_clear_extra_headers. Authorization, Cookie and Host are refused: credentials belong to the vault, not header strings.",
    inputSchema: {
      type: "object",
      properties: {
        headers: { type: "object", additionalProperties: { type: "string" }, description: "Header name → value map to inject on all requests" },
        tabId: { type: "integer", description: "Tab to affect; uses the active tab when omitted" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "session_clear_extra_headers",
    annotations: {
      title: "Clear injected HTTP headers",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    description: "Remove all headers previously set with session_set_extra_headers on the tab.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "integer", description: "Tab to affect; uses the active tab when omitted" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "session_emulate_media",
    annotations: {
      title: "Emulate media features",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    description:
      "Emulate CSS media features via CDP Emulation.setEmulatedMedia: prefers-color-scheme (light|dark|no-preference), prefers-reduced-motion (reduce|no-preference), color-gamut (srgb|p3|rec2020), forced-colors (active|none), and the display-type media (screen|print). Pass an empty features object to clear all emulation.",
    inputSchema: {
      type: "object",
      properties: {
        features: {
          type: "object",
          additionalProperties: { type: "string" },
          description: "Media feature → value map, e.g. {\"prefers-color-scheme\": \"dark\", \"prefers-reduced-motion\": \"reduce\"}",
        },
        tabId: { type: "integer", description: "Tab to emulate; uses the active tab when omitted" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "session_set_user_agent",
    annotations: {
      title: "Set user agent",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    description:
      "Override the tab's user agent via CDP Emulation.setUserAgentOverride, optionally with a different client-hints acceptLanguage and platform. Pass userAgent empty string to restore the real agent.",
    inputSchema: {
      type: "object",
      properties: {
        userAgent: { type: "string", description: "User-Agent string; empty restores the browser default" },
        acceptLanguage: { type: "string", description: "Accept-Language header value (e.g. en-US,en;q=0.9)" },
        platform: { type: "string", description: "Navigator platform override (e.g. Win32, iPhone)" },
        tabId: { type: "integer", description: "Tab to affect; uses the active tab when omitted" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "session_set_cookie",
    annotations: {
      title: "Set a cookie",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    description:
      "Set a cookie on the tab's current domain via CDP Network.setCookie — including HttpOnly cookies that document.cookie cannot touch. Domain defaults to the page's host; path defaults to /. SameSite one of Strict|Lax|None.",
    inputSchema: {
      type: "object",
      required: ["name", "value"],
      properties: {
        name: { type: "string" },
        value: { type: "string" },
        domain: { type: "string", description: "Cookie domain; defaults to the current page's host" },
        path: { type: "string", default: "/" },
        secure: { type: "boolean", default: false },
        httpOnly: { type: "boolean", default: false },
        sameSite: { type: "string", enum: ["Strict", "Lax", "None"] },
        expires: { type: "number", description: "Unix epoch seconds; omit for a session cookie" },
        tabId: { type: "integer", description: "Tab to affect; uses the active tab when omitted" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "session_clear_cookies",
    annotations: {
      title: "Clear cookies",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
    description:
      "Clear cookies via CDP. scope=browser (default) clears the whole browser profile's cookie jar — use between personas. scope=tab clears only cookies visible to the current page's domain.",
    inputSchema: {
      type: "object",
      properties: {
        scope: { type: "string", enum: ["browser", "tab"], default: "browser", description: "browser clears the profile jar; tab clears only the current domain" },
        tabId: { type: "integer", description: "Tab to affect for scope=tab; uses the active tab when omitted" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "session_set_zoom",
    annotations: {
      title: "Set page zoom",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    description:
      "Set the page scale factor via CDP Emulation.setPageScaleFactor — the pinch-zoom level, where 1 is 100%. Useful for overflow and responsive-layout checks. Pass 1 to restore.",
    inputSchema: {
      type: "object",
      required: ["level"],
      properties: {
        level: { type: "number", exclusiveMinimum: 0, description: "Page scale factor; 1 = 100%" },
        tabId: { type: "integer", description: "Tab to affect; uses the active tab when omitted" },
      },
      additionalProperties: false,
    },
  },
];

/**
 * The tools that work with no extension installed, derived from the definitions rather
 * than counted by hand.
 *
 * The manifest used to advertise `TOOL_DEFINITIONS.length` as the standalone count,
 * which claimed 22 when 8 of those refuse outright without the extension. A caller in
 * standalone mode was told it had recording and a credential vault, and found out
 * otherwise one error at a time.
 */
export const STANDALONE_TOOLS = TOOL_DEFINITIONS.filter((tool) => !tool.requiresExtension);

/**
 * A definition as the protocol defines it.
 *
 * `requiresExtension` is ours: it drives the published counts and the capability tests,
 * and it has no meaning in the MCP `Tool` interface. Returning it from `tools/list` puts a
 * field on the wire that no client asked for and none can interpret, so it is stripped
 * here rather than being kept out of the registry, where it earns its place.
 */
/**
 * The per-call browser choice, published on every tool. The bridge lifts it out
 * before validating a call (it routes the call and never reaches the extension),
 * but every schema is additionalProperties:false, so a host that validates
 * against the published schema refused it until it was listed here.
 */
export const BROWSER_ARGUMENT = {
  type: "string",
  description:
    "Which connected browser serves this call when more than one carries the T3rnel extension: chrome, brave, edge, chromium, opera. Refused, naming the connected browsers, when that browser is not connected. Omit to use the bridge's preference.",
};

export function toWireTool({ requiresExtension, ...tool }) {
  // `requireOneOf` is enforced here, never published: a top-level `anyOf` in an input
  // schema is refused outright by some MCP hosts, and an unknown keyword is noise to all.
  const { requireOneOf, ...inputSchema } = tool.inputSchema;
  const properties = { ...(inputSchema.properties ?? {}), browser: BROWSER_ARGUMENT };
  return { ...tool, inputSchema: { ...inputSchema, properties } };
}
export const EXTENSION_ONLY_TOOLS = TOOL_DEFINITIONS.filter((tool) => tool.requiresExtension);

export const SESSION_TOOLS = TOOL_DEFINITIONS;

const SESSION_TO_BROWSER_BASE = Object.fromEntries(
  TOOL_DEFINITIONS.map((tool) => [tool.name, tool.name.replace(/^session_/, "browser_")])
);

export const SESSION_TO_BROWSER = {
  ...SESSION_TO_BROWSER_BASE,
  session_install: null,
  session_login: "browser_vault_load",
  session_store_login: "browser_vault_save",
};

export function findTool(name) {
  return TOOL_DEFINITIONS.find((tool) => tool.name === name);
}

/**
 * Returns null when the arguments satisfy the schema, otherwise a sentence a
 * user can act on. Rejects unknown properties so typos fail loudly instead of
 * being silently dropped on the way to the browser.
 */
export function validateArguments(args, schema) {
  if (args === null || typeof args !== "object" || Array.isArray(args)) {
    return "arguments must be an object";
  }
  const properties = schema.properties || {};
  if (schema.additionalProperties === false) {
    for (const key of Object.keys(args)) {
      if (!(key in properties)) {
        return `Unknown argument: ${key}`;
      }
    }
  }
  for (const key of schema.required || []) {
    if (args[key] === undefined) {
      return `Missing required argument: ${key}`;
    }
  }
  /**
   * An element is named by `selector` or by a snapshot `ref`, and either will do.
   *
   * Publishing `selector` as required told every schema-validating client that a ref
   * alone could not be sent, so the snapshot-then-act loop the descriptions recommend
   * was unreachable over MCP. The rule the tool actually has is "one of these".
   */
  if (Array.isArray(schema.requireOneOf) && !schema.requireOneOf.some((key) => args[key] !== undefined)) {
    return `Missing required argument: pass ${schema.requireOneOf.join(" or ")}`;
  }
  for (const [key, prop] of Object.entries(properties)) {
    const value = args[key];
    if (value === undefined) continue;
    const typeError = checkType(key, value, prop);
    if (typeError) return typeError;
    if (prop.enum && !prop.enum.includes(value)) {
      return `${key} must be one of: ${prop.enum.join(", ")}`;
    }
    /**
     * The published bounds are part of the contract, not decoration.
     *
     * `ref` declares `^@?e\d+$` and the standalone page scripts splice it into an
     * attribute selector; an unchecked pattern let any string through to that splice.
     */
    if (prop.pattern && typeof value === "string" && !new RegExp(prop.pattern).test(value)) {
      return `${key} must match ${prop.pattern}, but got ${JSON.stringify(value)}`;
    }
    if (typeof value === "number" && typeof prop.minimum === "number" && value < prop.minimum) {
      return `${key} must be at least ${prop.minimum}, but got ${value}`;
    }
    if (typeof value === "number" && typeof prop.maximum === "number" && value > prop.maximum) {
      return `${key} must be at most ${prop.maximum}, but got ${value}`;
    }
  }
  return null;
}

function checkType(key, value, prop) {
  switch (prop.type) {
    case "string":
      return typeof value === "string" && value.length > 0 ? null : `${key} must be a non-empty string`;
    case "number":
      return typeof value === "number" && Number.isFinite(value) ? null : `${key} must be a number`;
    case "integer":
      return Number.isInteger(value) ? null : `${key} must be an integer`;
    case "boolean":
      return typeof value === "boolean" ? null : `${key} must be a boolean`;
    case "array":
      return Array.isArray(value) ? null : `${key} must be an array`;
    case "object":
      return value !== null && typeof value === "object" && !Array.isArray(value) ? null : `${key} must be an object`;
    default:
      return null;
  }
}
