(async () => {
  // Website opt-out: checked once at document_idle, before UI or listeners exist.
  const siteDisablesNavbro = Array.from(
    document.head?.querySelectorAll('meta[name="navbro-disable"]') || [],
  ).some((meta) => meta.getAttribute("content")?.trim().toLowerCase() === "true");
  if (siteDisablesNavbro) return;

  const STATE = {
    mode: "nav", // 'nav' | 'pass' | 'hint' | 'input'
    passModeSource: "none", // 'none' | 'filterlist' | 'manual'
    passOnceArmed: false,
    pendingSequence: null,
    pendingTimerId: null,
    toastHideTimerId: null,
    toastCleanupTimerId: null,
    qrOverlayEl: null,
    helpSession: null,
    tabWindowPickerSession: null,
    tabPickerSession: null,
    debugEntries: [],
    debugViewIndex: 0,
    hintSession: null,
    lastInputIndex: null,
    inputAnchorEl: null,
    uiSettings: {
      passModeVibisibility: "hide-filterlist-only",
      position: "top-right",
    },
  };

  const BADGE_ID = "navbro-mode-badge";
  const DEBUG_ID = "navbro-debug-panel";
  const TOAST_ID = "navbro-toast";
  const QR_OVERLAY_ID = "navbro-qr-overlay";
  const TAB_WINDOW_PICKER_ID = "navbro-tab-window-picker";
  const INPUT_ANCHOR_CLASS = "navbro-input-anchor";
  const YT_FOCUS_STYLE_ID = "navbro-yt-focus-style";
  const YT_FOCUS_ATTR = "data-navbro-yt-focus";
  const KEY_CONFIG = window.NAVBRO_KEY_CONFIG || {
    modeToggle: { key: "Insert", ctrl: true, alt: false, shift: false, meta: false },
    passOnceToggle: { key: "v", ctrl: true, alt: false, shift: false, meta: false },
    indicator: {
      passModeVibisibility: "hide-filterlist-only",
      position: "top-right",
    },
    scroll: {
      step: 120,
      fastStep: 360,
      pageHalfStepFactor: 0.5,
      pageFullStepFactor: 0.9,
      smoothScroll: true,
    },
    keySequence: { timeoutMs: 5000 },
    zoom: {
      step: 0.1,
      strongStep: 0.2,
      min: 0.3,
      max: 3,
      presets: { min: 0.5, max: 2, reset: 1 },
    },
    youtube: {
      playbackRates: [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2],
      qualityToggle: { low: "large", high: "hd1080" },
      qualityJump: "hd1440",
    },
    debug: { maxEntries: 10 },
    hints: {
      alphabetMode: "both",
      displayCovered: false,
      alphabets: { left: "asdfqwer", right: "jkl;uiop" },
      selectors: {
        current: "a[href], button, [role='button']",
        tab: "a[href]",
      },
    },
  };
  const DEBUG_VIEW_LINES = [0, 1, Math.max(1, KEY_CONFIG.debug?.maxEntries || 10)];
  const WEBEXT_RUNTIME = typeof browser !== "undefined" ? browser : typeof chrome !== "undefined" ? chrome : null;

  const getDefaultIndicatorSettings = () => ({
    passModeVibisibility: ["show-always", "hide-always", "hide-filterlist-only"].includes(
      KEY_CONFIG.indicator?.passModeVibisibility,
    )
      ? KEY_CONFIG.indicator.passModeVibisibility
      : "hide-filterlist-only",
    position: [
      "top-left",
      "top-center",
      "top-right",
      "center-left",
      "center-right",
      "bottom-left",
      "bottom-center",
      "bottom-right",
    ].includes(KEY_CONFIG.indicator?.position)
      ? KEY_CONFIG.indicator.position
      : "top-right",
  });

  const normalizeHost = (value) => {
    if (typeof value !== "string") return "";
    return value.trim().toLowerCase().replace(/^\.+/, "").replace(/\.+$/, "");
  };

  const hostRuleMatches = (host, rule) => {
    const normalizedHost = normalizeHost(host);
    const normalizedRule = normalizeHost(rule);
    if (!normalizedHost || !normalizedRule) return false;

    if (normalizedRule.startsWith("*.")) {
      const baseHost = normalizedRule.slice(2);
      return normalizedHost === baseHost || normalizedHost.endsWith(`.${baseHost}`);
    }

    return normalizedHost === normalizedRule;
  };

  // Read once before installing keyboard handlers; changes apply on page reload.
  let passModeDefaultHosts = ["mail.google.com"];
  try {
    const storage = WEBEXT_RUNTIME?.storage?.local;
    if (storage?.get) {
      const data = await storage.get({ passModeDefaultHosts });
      if (Array.isArray(data.passModeDefaultHosts)) {
        passModeDefaultHosts = data.passModeDefaultHosts;
      }
    }
  } catch {
    // Keep the initial defaults when extension storage is unavailable.
  }

  if (passModeDefaultHosts.some((rule) => hostRuleMatches(window.location.hostname, rule))) {
    STATE.mode = "pass";
    STATE.passModeSource = "filterlist";
    STATE.debugEntries.unshift(`init -> mode_pass (${window.location.hostname})`);
  }

  if (document.getElementById(BADGE_ID)) return;

  const badge = document.createElement("div");
  badge.id = BADGE_ID;
  badge.style.position = "fixed";
  badge.style.top = "8px";
  badge.style.right = "8px";
  badge.style.zIndex = "2147483647";
  badge.style.padding = "4px 8px";
  badge.style.borderRadius = "6px";
  badge.style.background = "#111";
  badge.style.color = "#fff";
  badge.style.fontFamily = "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";
  badge.style.fontSize = "12px";
  badge.style.lineHeight = "1";
  badge.style.opacity = "0.9";
  badge.style.pointerEvents = "none";

  const debugPanel = document.createElement("div");
  debugPanel.id = DEBUG_ID;
  debugPanel.style.position = "fixed";
  debugPanel.style.right = "8px";
  debugPanel.style.bottom = "8px";
  debugPanel.style.zIndex = "2147483647";
  debugPanel.style.minWidth = "260px";
  debugPanel.style.maxWidth = "420px";
  debugPanel.style.maxHeight = "220px";
  debugPanel.style.overflow = "hidden";
  debugPanel.style.padding = "8px";
  debugPanel.style.borderRadius = "8px";
  debugPanel.style.background = "rgba(17, 17, 17, 0.92)";
  debugPanel.style.color = "#f5f5f5";
  debugPanel.style.fontFamily = "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";
  debugPanel.style.fontSize = "11px";
  debugPanel.style.lineHeight = "1.35";
  debugPanel.style.pointerEvents = "none";
  debugPanel.style.whiteSpace = "pre-wrap";

  const toast = document.createElement("div");
  toast.id = TOAST_ID;
  toast.style.position = "fixed";
  toast.style.top = "12px";
  toast.style.left = "50%";
  toast.style.transform = "translate(-50%, -8px)";
  toast.style.zIndex = "2147483647";
  toast.style.padding = "8px 12px";
  toast.style.borderRadius = "8px";
  toast.style.background = "rgba(17, 17, 17, 0.92)";
  toast.style.color = "#f5f5f5";
  toast.style.border = "1px solid rgba(245, 245, 245, 0.5)";
  toast.style.fontFamily = "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";
  toast.style.fontSize = "12px";
  toast.style.lineHeight = "1.25";
  toast.style.whiteSpace = "pre-line";
  toast.style.textAlign = "left";
  toast.style.maxWidth = "min(92vw, 780px)";
  toast.style.boxShadow = "0 4px 16px rgba(0,0,0,0.28)";
  toast.style.pointerEvents = "none";
  toast.style.opacity = "0";
  toast.style.display = "none";
  toast.style.transition = "opacity 120ms ease-out, transform 120ms ease-out";

  const inputAnchorStyle = document.createElement("style");
  inputAnchorStyle.textContent = `
    .${INPUT_ANCHOR_CLASS} {
      outline: 2px solid rgba(122, 189, 255, 0.9) !important;
      outline-offset: 1px !important;
    }
  `;

  const INDICATOR_POSITIONS = new Set([
    "top-left",
    "top-center",
    "top-right",
    "center-left",
    "center-right",
    "bottom-left",
    "bottom-center",
    "bottom-right",
  ]);
  const PASS_MODE_VIBISIBILITY_VALUES = new Set(["show-always", "hide-always", "hide-filterlist-only"]);

  const applyStoredIndicatorSettings = (rawSettings = {}) => {
    const defaults = getDefaultIndicatorSettings();
    const nextPassModeVibisibility = PASS_MODE_VIBISIBILITY_VALUES.has(rawSettings.passModeVibisibility)
      ? rawSettings.passModeVibisibility
      : defaults.passModeVibisibility;
    const nextPosition = INDICATOR_POSITIONS.has(rawSettings.position) ? rawSettings.position : defaults.position;

    STATE.uiSettings = {
      passModeVibisibility: nextPassModeVibisibility,
      position: nextPosition,
    };
    renderModeBadge();
  };

  const loadIndicatorSettings = async () => {
    const storage = WEBEXT_RUNTIME?.storage?.local;
    if (!storage?.get) {
      applyStoredIndicatorSettings();
      return;
    }

    const defaults = getDefaultIndicatorSettings();
    try {
      const data = await storage.get({
        indicatorPassModeVibisibility: defaults.passModeVibisibility,
        indicatorPosition: defaults.position,
      });

      applyStoredIndicatorSettings({
        passModeVibisibility: data?.indicatorPassModeVibisibility,
        position: data?.indicatorPosition,
      });
    } catch {
      applyStoredIndicatorSettings();
    }
  };

  const applyBadgePosition = (position) => {
    badge.style.top = "";
    badge.style.right = "";
    badge.style.bottom = "";
    badge.style.left = "";
    badge.style.transform = "";

    if (position === "top-left") {
      badge.style.top = "8px";
      badge.style.left = "8px";
      return;
    }

    if (position === "top-center") {
      badge.style.top = "8px";
      badge.style.left = "50%";
      badge.style.transform = "translateX(-50%)";
      return;
    }

    if (position === "center-left") {
      badge.style.top = "50%";
      badge.style.left = "8px";
      badge.style.transform = "translateY(-50%)";
      return;
    }

    if (position === "center-right") {
      badge.style.top = "50%";
      badge.style.right = "8px";
      badge.style.transform = "translateY(-50%)";
      return;
    }

    if (position === "bottom-left") {
      badge.style.bottom = "8px";
      badge.style.left = "8px";
      return;
    }

    if (position === "bottom-center") {
      badge.style.bottom = "8px";
      badge.style.left = "50%";
      badge.style.transform = "translateX(-50%)";
      return;
    }

    if (position === "bottom-right") {
      badge.style.bottom = "8px";
      badge.style.right = "8px";
      return;
    }

    // default: top-right
    badge.style.top = "8px";
    badge.style.right = "8px";
  };

  const shouldHideBadgeInPassMode = () => {
    if (STATE.mode !== "pass") return false;

    const behavior = STATE.uiSettings.passModeVibisibility;
    if (behavior === "hide-always") return true;
    if (behavior === "show-always") return false;
    return STATE.passModeSource === "filterlist";
  };

  const renderModeBadge = () => {
    const isWaitingNext = STATE.pendingSequence !== null;
    const isHint = STATE.mode === "hint";
    const isInput = STATE.mode === "input";
    const isPassOnce = STATE.passOnceArmed && STATE.mode === "nav";
    applyBadgePosition(STATE.uiSettings.position);
    badge.style.display = shouldHideBadgeInPassMode() ? "none" : "block";
    badge.textContent = isPassOnce ? "pass1" : STATE.mode;
    badge.style.background = isHint
      ? "#7cc7e8"
      : isInput
        ? "#9ad7a5"
        : isPassOnce || isWaitingNext
          ? "#f2c48d"
          : "#111";
    badge.style.color = isHint || isInput || isPassOnce || isWaitingNext ? "#1f1f1f" : "#fff";
  };

  const renderDebugPanel = () => {
    const visibleLines = DEBUG_VIEW_LINES[STATE.debugViewIndex] ?? 0;

    if (visibleLines <= 0) {
      debugPanel.style.display = "none";
      return;
    }

    debugPanel.style.display = "block";
    debugPanel.textContent = STATE.debugEntries.slice(0, visibleLines).join("\n");
  };

  const pushDebug = (entry) => {
    STATE.debugEntries.unshift(entry);
    STATE.debugEntries = STATE.debugEntries.slice(0, KEY_CONFIG.debug.maxEntries);
    renderDebugPanel();
  };

  const toggleDebugView = () => {
    STATE.debugViewIndex = (STATE.debugViewIndex + 1) % DEBUG_VIEW_LINES.length;
    const visibleLines = DEBUG_VIEW_LINES[STATE.debugViewIndex] ?? 0;
    const label = visibleLines === 0 ? "hidden" : visibleLines === 1 ? "1_line" : `${visibleLines}_lines`;
    pushDebug(`?d -> debug_${label}`);
  };

  const HOTKEYS_HELP_GROUPS = [
    {
      title: "Navigation & scrolling",
      rows: [
        ["j / k / J / K", "scroll ↓/↑ (normal/fast)"],
        ["gg / G", "top / bottom"],
        ["Ctrl-d / Ctrl-u", "half page ↓ / ↑"],
        ["Ctrl-f / Ctrl-b", "full page ↓ / ↑"],
      ],
    },
    {
      title: "Hints, search & input",
      rows: [
        ["f / F / T", "hints (current / bg tab / fg tab)"],
        ["/", "native find"],
        ["i / Esc", "input mode / back to nav"],
        ["Ctrl-v", "pass next key to browser (nav)"],
        ["gi", "focus next important input"],
      ],
    },
    {
      title: "URL, yank & zoom",
      rows: [
        ["gu / gU", "URL parent / URL root"],
        ["g_ / g$", "first tab / latest tab"],
        ["yy / yY / yq", "copy URL / copy title+URL / QR"],
        ["zz / zi / zd", "zoom reset / in / out"],
        ["zI / zD / zm / zM", "zoom in++ / out++ / min / max"],
        ["z] / z[ (also zr / zR / ZR)", "YouTube speed +0.25 / -0.25"],
        ["zq / zQ", "YouTube quality toggle 480p↔1080p / jump 1440p"],
        ["zf", "YouTube focus video"],
      ],
    },
    {
      title: "Tabs & history",
      rows: [
        ["w / u", "close tab / restore tab"],
        ["gf", "open new tab after current"],
        ["tt / g'", "search window tabs / previous dialog jump"],
        ["' / - / +", "history back / back / forward"],
        ["ga / gr", "focus next tab playing audio / random tab"],
        ["td", "move tab to selected window"],
        ["tD", "detach tab to new window"],
        ["Alt-h / l, Alt-, / .", "tab prev / next"],
        ["Ctrl-Alt-h / l", "tab prev / next"],
        ["Alt-0 / Alt-$", "first / last tab"],
        ["Alt-Shift-h / l, Alt-Shift-, / .", "move tab left / right"],
      ],
    },
    {
      title: "Debug & help",
      rows: [["?d / ??", "debug panel / hotkeys help"]],
    },
  ];

  const escapeHtml = (value) => {
    return String(value)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  };

  const closeHotkeysHelp = () => {
    const session = STATE.helpSession;
    if (!session) return;
    STATE.helpSession = null;
    session.overlay.remove();
    if (session.previousFocus?.isConnected) session.previousFocus.focus({ preventScroll: true });
  };

  const showHotkeysHelp = () => {
    if (!document.body || STATE.helpSession) return;

    const overlay = document.createElement("div");
    overlay.id = "navbro-hotkeys-help";
    overlay.style.cssText = "position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.45);padding:24px;box-sizing:border-box;";
    const dialog = document.createElement("section");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-label", "Navbro hotkeys help");
    dialog.tabIndex = -1;
    dialog.style.cssText = "box-sizing:border-box;width:960px;max-width:100%;max-height:90vh;overflow:auto;padding:24px;border:1px solid #444;border-radius:0;background:#202020;color:#e0e0e0;font:16px/1.6 system-ui,sans-serif;box-shadow:0 16px 64px #0006;outline:none;text-align:left;color-scheme:dark;";
    const title = document.createElement("h2");
    title.textContent = "Hotkeys (nav mode)";
    title.style.cssText = "margin:0;font:inherit;font-size:24px;";
    const instructions = document.createElement("p");
    instructions.textContent = "j/k to scroll · / to search help · Esc to close";
    instructions.style.cssText = "margin:8px 0 16px;color:#999;";
    const search = document.createElement("input");
    search.type = "search";
    search.placeholder = "Search hotkeys…";
    search.setAttribute("aria-label", "Search hotkeys help");
    search.hidden = true;
    search.style.cssText = "box-sizing:border-box;width:100%;padding:12px;margin-bottom:12px;border:1px solid #444;border-radius:0;background:#2b2b2b;color:#e0e0e0;font:inherit;";
    const results = document.createElement("div");
    const render = () => {
      const query = search.value.trim().toLowerCase();
      const groups = HOTKEYS_HELP_GROUPS.map((group) => {
        const rows = group.rows.filter(([keys, action]) =>
          `${group.title} ${keys} ${action}`.toLowerCase().includes(query),
        );
        if (!rows.length) return "";
        return `<section style="margin:0;padding:0;border:0;background:transparent"><h3 style="margin:16px 0 8px;font-family:inherit;font-size:18px;font-weight:600;line-height:1.4;color:#e0e0e0">${escapeHtml(group.title)}</h3>${rows.map(([keys, action]) =>
          `<div style="display:grid;grid-template-columns:minmax(140px,40%) 1fr;gap:16px;align-items:baseline;padding:5px 0"><span><kbd style="display:inline-block;padding:3px 9px;border:0;border-radius:0;background:#353535;color:#e0e0e0;font:14px/1.5 ui-monospace,monospace;white-space:normal">${escapeHtml(keys)}</kbd></span><span>${escapeHtml(action)}</span></div>`,
        ).join("")}</section>`;
      }).join("");
      results.innerHTML = groups || "<p>No matching hotkeys.</p>";
    };
    search.addEventListener("input", render);
    dialog.append(title, instructions, search, results);
    overlay.appendChild(dialog);
    STATE.helpSession = { overlay, dialog, search, previousFocus: document.activeElement };
    document.body.appendChild(overlay);
    render();
    dialog.focus({ preventScroll: true });
  };

  const showToast = (message, durationMs = 2000, options = {}) => {
    if (!document.body) return;

    if (STATE.toastHideTimerId !== null) {
      clearTimeout(STATE.toastHideTimerId);
      STATE.toastHideTimerId = null;
    }

    if (STATE.toastCleanupTimerId !== null) {
      clearTimeout(STATE.toastCleanupTimerId);
      STATE.toastCleanupTimerId = null;
    }

    if (options.isHtml) {
      toast.innerHTML = message;
    } else {
      toast.textContent = message;
    }

    toast.style.display = "block";
    toast.style.opacity = "0";
    toast.style.transform = "translate(-50%, -8px)";

    window.requestAnimationFrame(() => {
      toast.style.opacity = "1";
      toast.style.transform = "translate(-50%, 0px)";
    });

    STATE.toastHideTimerId = window.setTimeout(() => {
      toast.style.opacity = "0";
      toast.style.transform = "translate(-50%, -8px)";

      STATE.toastCleanupTimerId = window.setTimeout(() => {
        toast.style.display = "none";
        STATE.toastCleanupTimerId = null;
      }, 140);

      STATE.toastHideTimerId = null;
    }, durationMs);
  };

  const mountUi = () => {
    if (!document.body) return false;

    if (!document.getElementById(BADGE_ID)) {
      renderModeBadge();
      document.body.appendChild(badge);
    }

    if (!document.getElementById(DEBUG_ID)) {
      renderDebugPanel();
      document.body.appendChild(debugPanel);
    }

    if (!document.getElementById(TOAST_ID)) {
      document.body.appendChild(toast);
    }

    if (!document.head.contains(inputAnchorStyle)) {
      document.head.appendChild(inputAnchorStyle);
    }

    return true;
  };

  // Page-owned shortcuts are read once, just like the full website opt-out.
  const parsePassthroughKey = (token) => {
    const modifiers = { ctrl: false, alt: false, shift: false, meta: false };
    let key = token;
    let match;
    while ((match = /^(Ctrl|Alt|Shift|Meta)\+/i.exec(key))) {
      const modifier = match[1].toLowerCase();
      if (modifiers[modifier]) return null;
      modifiers[modifier] = true;
      key = key.slice(match[0].length);
    }

    const namedKeys = [
      "Enter", "Escape", "Tab", "Backspace", "Delete", "Insert", "Home", "End",
      "PageUp", "PageDown", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
      "Space", ...Array.from({ length: 24 }, (_, i) => `F${i + 1}`),
    ];
    const namedKey = namedKeys.find((name) => name.toLowerCase() === key.toLowerCase());
    if (namedKey) {
      key = namedKey === "Space" ? " " : namedKey;
    } else if (key.length !== 1) {
      return null; // Sequences and unknown key names are not supported.
    }

    const letter = /^[a-z]$/i.test(key);
    if (letter && key === key.toUpperCase()) modifiers.shift = true;
    return {
      ...modifiers,
      key: letter ? key.toLowerCase() : key,
      letter,
      // Symbols can require Shift on some keyboard layouts (e.g. '?' or '+').
      matchShift: modifiers.shift || letter || !!namedKey,
    };
  };

  const sitePassthroughKeys = Array.from(
    document.head?.querySelectorAll('meta[name="navbro-passthrough-keys"]') || [],
  ).flatMap((meta) => (meta.getAttribute("content") || "").split(/\s+/))
    .map(parsePassthroughKey).filter(Boolean);

  const isSitePassthroughKey = (event) => sitePassthroughKeys.some((combo) => (
    (combo.letter ? event.key.toLowerCase() : event.key) === combo.key &&
    event.ctrlKey === combo.ctrl && event.altKey === combo.alt &&
    event.metaKey === combo.meta && (!combo.matchShift || event.shiftKey === combo.shift)
  ));

  const matchesCombo = (event, combo) => {
    return (
      event.key === combo.key &&
      event.ctrlKey === !!combo.ctrl &&
      event.altKey === !!combo.alt &&
      event.shiftKey === !!combo.shift &&
      event.metaKey === !!combo.meta
    );
  };

  const isModifierKey = (key) => {
    return key === "Shift" || key === "Control" || key === "Alt" || key === "Meta";
  };

  const clearPendingTimer = () => {
    if (STATE.pendingTimerId !== null) {
      clearTimeout(STATE.pendingTimerId);
      STATE.pendingTimerId = null;
    }
  };

  const resetPendingSequence = () => {
    clearPendingTimer();
    STATE.pendingSequence = null;
    renderModeBadge();
  };

  const schedulePendingTimeout = () => {
    clearPendingTimer();
    STATE.pendingTimerId = window.setTimeout(() => {
      if (STATE.pendingSequence !== null) {
        const timeoutSec = KEY_CONFIG.keySequence.timeoutMs / 1000;
        pushDebug(`<timeout ${timeoutSec}sec> -> none, reset`);
        resetPendingSequence();
      }
    }, KEY_CONFIG.keySequence.timeoutMs);
  };

  const clearPassOnce = () => {
    if (!STATE.passOnceArmed) return;
    STATE.passOnceArmed = false;
    renderModeBadge();
  };

  const armPassOnce = () => {
    if (STATE.mode !== "nav") return false;
    resetPendingSequence();
    clearHintSession({ restoreNavMode: false });
    closeTabWindowPicker("pass1_arm");
    STATE.passOnceArmed = true;
    renderModeBadge();
    pushDebug("Ctrl-v -> pass1_wait_next");
    return true;
  };

  const consumePassOnce = (keyLabel) => {
    if (!STATE.passOnceArmed) return;
    STATE.passOnceArmed = false;
    renderModeBadge();
    pushDebug(`pass1 -> passed ${keyLabel}`);
  };

  const toggleMode = () => {
    const nextMode = STATE.mode === "nav" ? "pass" : "nav";
    STATE.mode = nextMode;
    STATE.passModeSource = nextMode === "pass" ? "manual" : "none";
    resetPendingSequence();
    clearPassOnce();
    clearHintSession({ restoreNavMode: false });
    closeTabWindowPicker("mode_toggle");
    renderModeBadge();
    pushDebug(`mode -> ${STATE.mode}`);
  };

  const scrollByY = (deltaY) => {
    const behavior = KEY_CONFIG.scroll.smoothScroll ? "auto" : "instant";
    window.scrollBy({ top: deltaY, left: 0, behavior });
  };

  const getPageStep = (factor) => {
    return Math.max(1, Math.round(window.innerHeight * factor));
  };

  const scrollToTop = () => {
    const behavior = KEY_CONFIG.scroll.smoothScroll ? "auto" : "instant";
    window.scrollTo({ top: 0, left: 0, behavior });
  };

  const scrollToBottom = () => {
    const behavior = KEY_CONFIG.scroll.smoothScroll ? "auto" : "instant";
    const scrollingEl = document.scrollingElement || document.documentElement || document.body;
    const maxY = Math.max((scrollingEl?.scrollHeight || 0) - window.innerHeight, 0);
    window.scrollTo({ top: maxY, left: 0, behavior });
  };

  const sendRuntimeMessage = (message) => {
    if (!WEBEXT_RUNTIME?.runtime?.sendMessage) {
      pushDebug("runtime_send -> unavailable");
      return;
    }

    try {
      void WEBEXT_RUNTIME.runtime.sendMessage(message);
    } catch {
      pushDebug("runtime_send -> failed");
    }
  };

  const sendRuntimeMessageWithResponse = async (message) => {
    if (!WEBEXT_RUNTIME?.runtime?.sendMessage) {
      pushDebug("runtime_send -> unavailable");
      return null;
    }

    try {
      return await WEBEXT_RUNTIME.runtime.sendMessage(message);
    } catch {
      pushDebug("runtime_send -> failed");
      return null;
    }
  };

  const closeTabPicker = () => {
    const session = STATE.tabPickerSession;
    if (!session) return;
    STATE.tabPickerSession = null;
    session.overlay.remove();
    if (session.previousFocus?.isConnected) session.previousFocus.focus({ preventScroll: true });
  };

  const updateTabPickerCounts = () => {
    const session = STATE.tabPickerSession;
    if (!session) return;
    const top = session.list.scrollTop;
    const bottom = top + session.list.clientHeight;
    const above = session.rows.filter((row) => row.offsetTop + row.offsetHeight <= top).length;
    const below = session.rows.filter((row) => row.offsetTop >= bottom).length;
    session.above.textContent = `↑ ${above}`;
    session.below.textContent = `↓ ${below}`;
  };

  // Fill the remaining visible slots with empty, non-selectable rows so the
  // dialog keeps the same size when the tab count (or filter result) shrinks.
  const padTabPickerRows = (rowHeight) => {
    const session = STATE.tabPickerSession;
    if (!session) return;
    const height = rowHeight || 60;
    const slots = Math.floor((session.list.clientHeight || 0) / height);
    while (session.list.children.length < slots) {
      const filler = document.createElement("div");
      filler.setAttribute("aria-hidden", "true");
      filler.style.cssText = `box-sizing:border-box;height:${height}px;padding:8px 12px;border-radius:0;`;
      session.list.appendChild(filler);
    }
  };

  const renderTabPicker = () => {
    const session = STATE.tabPickerSession;
    if (!session) return;
    const query = session.search.hidden ? "" : session.search.value.trim().toLowerCase();
    session.filtered = session.tabs.filter((tab) => `${tab.title} ${tab.url}`.toLowerCase().includes(query));
    session.selectedIndex = Math.max(0, Math.min(session.selectedIndex, session.filtered.length - 1));
    session.list.replaceChildren();
    session.rows = [];
    if (!session.filtered.length) {
      session.list.textContent = session.loading ? "Loading tabs…" : "No matching tabs.";
      padTabPickerRows();
      updateTabPickerCounts();
      return;
    }
    session.filtered.forEach((tab, index) => {
      const row = document.createElement("div");
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", String(index === session.selectedIndex));
      row.style.cssText = `padding:8px 12px;border-radius:0;overflow-wrap:anywhere;background:${index === session.selectedIndex ? "#353535" : "transparent"};`;
      const pageTitle = document.createElement("div");
      pageTitle.textContent = `${tab.active ? "* " : ""}${tab.title || "(untitled)"}`;
      pageTitle.style.cssText = "font:16px/1.5 system-ui,sans-serif;color:#e0e0e0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;";
      const url = document.createElement("div");
      url.textContent = tab.url || "";
      url.style.cssText = "font:13px/1.5 ui-monospace,monospace;color:#999;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;";
      row.append(pageTitle, url);
      session.list.appendChild(row);
      session.rows.push(row);
    });
    padTabPickerRows(session.rows[0]?.offsetHeight);
    const selected = session.rows[session.selectedIndex];
    const centeredTop = selected.offsetTop + selected.offsetHeight / 2 - session.list.clientHeight / 2;
    session.list.scrollTop = Math.max(0, Math.min(centeredTop, session.list.scrollHeight - session.list.clientHeight));
    updateTabPickerCounts();
  };

  const previewRandomTab = () => {
    const session = STATE.tabPickerSession;
    const current = session.filtered[session.selectedIndex];
    if (!current) return;
    // Seed the initial selection once; undo never removes recent choices.
    if (!session.randomRecent.length) session.randomRecent.push(current.id);
    const candidates = session.filtered.filter((tab) => tab.id !== current.id && !session.randomRecent.includes(tab.id));
    if (!candidates.length) {
      showToast("No new tabs to preview");
      return;
    }
    const target = candidates[Math.floor(Math.random() * candidates.length)];
    session.randomUndo.push(current.id);
    session.randomUndo = session.randomUndo.slice(-25);
    session.randomRecent.push(target.id);
    session.randomRecent = session.randomRecent.slice(-25);
    session.selectedIndex = session.filtered.findIndex((tab) => tab.id === target.id);
    renderTabPicker();
  };

  const undoRandomTabPreview = () => {
    const session = STATE.tabPickerSession;
    while (session.randomUndo.length) {
      const tabId = session.randomUndo.pop();
      const index = session.filtered.findIndex((tab) => tab.id === tabId);
      if (index < 0) continue;
      session.selectedIndex = index;
      renderTabPicker();
      return;
    }
    showToast("No random tab move to undo");
  };

  const startTabPicker = async () => {
    if (!document.body || STATE.tabPickerSession) return;
    const overlay = document.createElement("div");
    overlay.id = "navbro-tab-picker";
    overlay.style.cssText = "position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.45);padding:24px;box-sizing:border-box;";
    const dialog = document.createElement("section");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-label", "Window tabs");
    dialog.tabIndex = -1;
    dialog.style.cssText = "box-sizing:border-box;width:960px;max-width:100%;max-height:90vh;padding:24px;border:1px solid #444;border-radius:0;background:#202020;color:#e0e0e0;font:16px/1.6 system-ui,sans-serif;box-shadow:0 16px 64px #0006;outline:none;text-align:left;color-scheme:dark;";
    const title = document.createElement("h2");
    title.textContent = "Window tabs";
    title.style.cssText = "margin:0;font:inherit;font-size:24px;";
    const caption = document.createElement("p");
    caption.textContent = "j/k or ↑/↓ select · J/K move 5 · gg/G first/last · r random · u undo random · / search · Enter jump · Esc close";
    caption.style.cssText = "margin:8px 0 16px;color:#999;";
    const search = document.createElement("input");
    search.type = "search";
    search.hidden = true;
    search.placeholder = "Search tabs…";
    search.setAttribute("aria-label", "Search tabs");
    search.style.cssText = "box-sizing:border-box;width:100%;padding:12px;margin-bottom:12px;border:1px solid #444;border-radius:0;background:#2b2b2b;color:#e0e0e0;font:inherit;";
    const list = document.createElement("div");
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-label", "Tabs");
    list.style.cssText = "position:relative;height:min(55vh,520px);overflow:auto;scroll-behavior:auto;";
    const above = document.createElement("div");
    const below = document.createElement("div");
    above.setAttribute("aria-label", "Tabs above the visible list");
    below.setAttribute("aria-label", "Tabs below the visible list");
    above.style.cssText = below.style.cssText = "text-align:center;color:#999;font-size:13px;padding:4px;";
    dialog.append(title, caption, search, above, list, below);
    overlay.appendChild(dialog);
    const session = { overlay, dialog, search, list, above, below, rows: [], tabs: [], filtered: [], selectedIndex: 0, pendingGAt: null, randomRecent: [], randomUndo: [], loading: true, jumping: false, previousFocus: document.activeElement };
    STATE.tabPickerSession = session;
    list.addEventListener("scroll", updateTabPickerCounts);
    search.addEventListener("input", () => {
      session.pendingGAt = null;
      session.selectedIndex = 0;
      renderTabPicker();
    });
    document.body.appendChild(overlay);
    renderTabPicker();
    dialog.focus({ preventScroll: true });
    const response = await sendRuntimeMessageWithResponse({ type: "navbro.tab.list" });
    if (STATE.tabPickerSession !== session) return;
    session.loading = false;
    if (!Array.isArray(response?.tabs)) {
      closeTabPicker();
      showToast("Failed to list tabs");
      return;
    }
    session.tabs = response.tabs;
    session.selectedIndex = Math.max(0, session.tabs.findIndex((tab) => tab.active));
    renderTabPicker();
  };

  const handleTabPickerInput = (event) => {
    const session = STATE.tabPickerSession;
    const searching = document.activeElement === session.search;
    const modified = event.ctrlKey || event.altKey || event.metaKey;
    event.stopImmediatePropagation();
    if (event.isComposing) {
      if (!searching) event.preventDefault();
      return;
    }
    const pendingGAt = session.pendingGAt;
    if (!isModifierKey(event.key)) session.pendingGAt = null;
    if (!searching && !modified && event.key === "g") {
      event.preventDefault();
      if (event.repeat) return;
      if (pendingGAt !== null && Date.now() - pendingGAt <= (KEY_CONFIG.keySequence?.timeoutMs || 5000)) {
        session.selectedIndex = 0;
        renderTabPicker();
      } else {
        session.pendingGAt = Date.now();
      }
    } else if (!searching && !modified && event.key === "G") {
      event.preventDefault();
      session.selectedIndex = Math.max(0, session.filtered.length - 1);
      renderTabPicker();
    } else if (!searching && !modified && event.key === "r") {
      event.preventDefault();
      previewRandomTab();
    } else if (!searching && !modified && event.key === "u") {
      event.preventDefault();
      undoRandomTabPreview();
    } else if (event.key === "Escape") {
      event.preventDefault();
      if (!session.search.hidden) {
        session.search.hidden = true;
        renderTabPicker();
        session.dialog.focus({ preventScroll: true });
      } else {
        closeTabPicker();
      }
    } else if (event.key === "/" && !searching && !modified) {
      event.preventDefault();
      session.search.hidden = false;
      renderTabPicker();
      session.search.focus({ preventScroll: true });
    } else if (!modified && (event.key === "ArrowDown" || event.key === "ArrowUp" || (!searching && ["j", "k", "J", "K"].includes(event.key)))) {
      event.preventDefault();
      const direction = event.key.toLowerCase() === "j" || event.key === "ArrowDown" ? 1 : -1;
      const step = !searching && (event.key === "J" || event.key === "K" || (event.shiftKey && ["j", "k"].includes(event.key))) ? 5 : 1;
      const count = session.filtered.length;
      if (count) session.selectedIndex = ((session.selectedIndex + direction * step) % count + count) % count;
      renderTabPicker();
    } else if (event.key === "Enter") {
      event.preventDefault();
      const tab = session.filtered[session.selectedIndex];
      if (!tab || session.jumping || event.isComposing) return;
      session.jumping = true;
      void sendRuntimeMessageWithResponse({ type: "navbro.tab.jump", tabId: tab.id }).then((result) => {
        if (STATE.tabPickerSession !== session) return;
        session.jumping = false;
        if (result?.ok) closeTabPicker();
        else showToast("Failed to jump to tab; it may have closed");
      });
    } else if (event.key === "Tab") {
      event.preventDefault();
      (session.search.hidden ? session.dialog : session.search).focus({ preventScroll: true });
    } else if (!searching || modified) {
      event.preventDefault();
    }
  };

  const closeTabWindowPicker = (reason = "close") => {
    const session = STATE.tabWindowPickerSession;
    if (!session) return false;

    session.overlay.remove();
    STATE.tabWindowPickerSession = null;
    pushDebug(`td -> ${reason}`);
    return true;
  };

  const renderTabWindowPicker = () => {
    const session = STATE.tabWindowPickerSession;
    if (!session) return;

    const { windows, selectedIndex, listEl } = session;
    listEl.innerHTML = "";

    windows.forEach((item, index) => {
      const row = document.createElement("div");
      const marker = index === selectedIndex ? "> " : "  ";
      const currentWindowSuffix = item.isCurrentWindow ? " *" : "";
      row.textContent = `${marker}${item.activeTabTitle} (${item.tabCount})${currentWindowSuffix}`;
      row.style.padding = "2px 0";
      row.style.whiteSpace = "pre";
      row.style.color = index === selectedIndex ? "#ffd58a" : "#f5f5f5";
      row.style.fontWeight = index === selectedIndex ? "700" : "500";
      listEl.appendChild(row);
    });
  };

  const startTabWindowPicker = async () => {
    if (!document.body) return;
    closeTabWindowPicker("replace");

    const response = await sendRuntimeMessageWithResponse({ type: "navbro.window.list_for_tab_move" });
    const windows = Array.isArray(response?.windows) ? response.windows : [];

    if (!windows.length) {
      pushDebug("td -> no_windows");
      showToast("No windows found", 1600);
      return;
    }

    const firstOtherWindowIndex = windows.findIndex((item) => !item.isCurrentWindow);
    const initialIndex = firstOtherWindowIndex >= 0 ? firstOtherWindowIndex : 0;

    const overlay = document.createElement("div");
    overlay.id = TAB_WINDOW_PICKER_ID;
    overlay.style.position = "fixed";
    overlay.style.left = "0";
    overlay.style.top = "0";
    overlay.style.width = "100vw";
    overlay.style.height = "100vh";
    overlay.style.display = "flex";
    overlay.style.alignItems = "center";
    overlay.style.justifyContent = "center";
    overlay.style.background = "rgba(10, 10, 14, 0.72)";
    overlay.style.backdropFilter = "blur(1px)";
    overlay.style.zIndex = "2147483646";
    overlay.style.pointerEvents = "none";

    const card = document.createElement("div");
    card.style.display = "flex";
    card.style.flexDirection = "column";
    card.style.gap = "8px";
    card.style.minWidth = "min(92vw, 780px)";
    card.style.maxWidth = "min(92vw, 780px)";
    card.style.padding = "14px 16px";
    card.style.borderRadius = "10px";
    card.style.background = "rgba(17, 17, 17, 0.95)";
    card.style.border = "1px solid rgba(245, 245, 245, 0.35)";
    card.style.boxShadow = "0 10px 26px rgba(0, 0, 0, 0.45)";

    const title = document.createElement("div");
    title.textContent = "Move tab to window (td)";
    title.style.fontFamily = "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";
    title.style.fontSize = "13px";
    title.style.fontWeight = "700";
    title.style.color = "#f5f5f5";

    const caption = document.createElement("div");
    caption.textContent = "j/k select • Enter move after active tab • Ctrl+Enter move to end • Esc close";
    caption.style.fontFamily = "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";
    caption.style.fontSize = "11px";
    caption.style.color = "rgba(245, 245, 245, 0.9)";

    const listEl = document.createElement("div");
    listEl.style.display = "flex";
    listEl.style.flexDirection = "column";
    listEl.style.gap = "1px";
    listEl.style.maxHeight = "48vh";
    listEl.style.overflow = "hidden";
    listEl.style.fontFamily = "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";
    listEl.style.fontSize = "12px";
    listEl.style.lineHeight = "1.35";

    card.appendChild(title);
    card.appendChild(caption);
    card.appendChild(listEl);
    overlay.appendChild(card);
    document.body.appendChild(overlay);

    STATE.tabWindowPickerSession = {
      overlay,
      listEl,
      windows,
      selectedIndex: initialIndex,
    };

    renderTabWindowPicker();
    pushDebug(`td -> window_picker (${windows.length})`);
  };

  const handleTabWindowPickerInput = (event) => {
    const session = STATE.tabWindowPickerSession;
    if (!session) return false;

    const key = event.key;

    if (key === "Escape") {
      closeTabWindowPicker("cancel");
      return true;
    }

    if (key === "j" || key === "ArrowDown") {
      session.selectedIndex = (session.selectedIndex + 1) % session.windows.length;
      renderTabWindowPicker();
      return true;
    }

    if (key === "k" || key === "ArrowUp") {
      session.selectedIndex = (session.selectedIndex - 1 + session.windows.length) % session.windows.length;
      renderTabWindowPicker();
      return true;
    }

    if (key === "Enter") {
      const selected = session.windows[session.selectedIndex];
      if (!selected?.windowId) return true;

      const placement = event.ctrlKey ? "end" : "after_active";
      const typeLabel = placement === "end" ? "end" : "after_active";

      void sendRuntimeMessageWithResponse({
        type: "navbro.tab.move_to_window",
        targetWindowId: selected.windowId,
        placement,
      }).then((result) => {
        if (result?.ok) {
          showToast(placement === "end" ? "Tab moved to window end" : "Tab moved after active tab", 1800);
        } else {
          showToast("Failed to move tab", 1800);
        }
      });

      closeTabWindowPicker(`move_${typeLabel}`);
      return true;
    }

    return true;
  };

  const requestTabZoom = (action) => {
    const zoomConfig = KEY_CONFIG.zoom || {};
    sendRuntimeMessage({
      type: "navbro.tab.zoom",
      action,
      step: Number(zoomConfig.step) || 0.1,
      strongStep: Number(zoomConfig.strongStep) || 0.2,
      min: Number(zoomConfig.min) || 0.3,
      max: Number(zoomConfig.max) || 3,
      presets: {
        min: Number(zoomConfig.presets?.min) || 0.5,
        max: Number(zoomConfig.presets?.max) || 2,
        reset: Number(zoomConfig.presets?.reset) || 1,
      },
    });
  };

  const isYouTubePage = () => {
    const host = window.location.hostname.toLowerCase();
    return host === "youtube.com" || host.endsWith(".youtube.com");
  };

  const isYouTubeWatchPage = () => {
    return isYouTubePage() && window.location.pathname === "/watch";
  };

  const getYouTubeRateSteps = () => {
    const configuredRates = Array.isArray(KEY_CONFIG.youtube?.playbackRates)
      ? KEY_CONFIG.youtube.playbackRates
      : [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

    const normalized = configuredRates
      .map((value) => Number(value))
      .filter((value) => Number.isFinite(value) && value >= 0.1)
      .map((value) => Math.round(value * 100) / 100)
      .filter((value, index, arr) => arr.indexOf(value) === index)
      .sort((a, b) => a - b);

    return normalized.length ? normalized : [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
  };

  const getActiveYouTubeVideo = () => {
    const video = document.querySelector("video.html5-main-video") || document.querySelector("video");
    return video instanceof HTMLVideoElement ? video : null;
  };

  const ensureYouTubeFocusStyleInjected = () => {
    if (document.getElementById(YT_FOCUS_STYLE_ID)) return;

    const style = document.createElement("style");
    style.id = YT_FOCUS_STYLE_ID;
    style.textContent = `
      html[${YT_FOCUS_ATTR}="1"],
      html[${YT_FOCUS_ATTR}="1"] body {
        overflow: hidden !important;
        background: #000 !important;
      }

      html[${YT_FOCUS_ATTR}="1"] ytd-masthead,
      html[${YT_FOCUS_ATTR}="1"] #masthead-container,
      html[${YT_FOCUS_ATTR}="1"] #guide,
      html[${YT_FOCUS_ATTR}="1"] ytd-mini-guide-renderer,
      html[${YT_FOCUS_ATTR}="1"] #secondary,
      html[${YT_FOCUS_ATTR}="1"] #below,
      html[${YT_FOCUS_ATTR}="1"] #related,
      html[${YT_FOCUS_ATTR}="1"] ytd-comments,
      html[${YT_FOCUS_ATTR}="1"] #chat,
      html[${YT_FOCUS_ATTR}="1"] #panels,
      html[${YT_FOCUS_ATTR}="1"] ytd-merch-shelf-renderer,
      html[${YT_FOCUS_ATTR}="1"] ytd-engagement-panel-section-list-renderer,
      html[${YT_FOCUS_ATTR}="1"] ytd-miniplayer,
      html[${YT_FOCUS_ATTR}="1"] tp-yt-app-drawer {
        display: none !important;
      }

      html[${YT_FOCUS_ATTR}="1"] ytd-watch-flexy,
      html[${YT_FOCUS_ATTR}="1"] ytd-watch-flexy #columns,
      html[${YT_FOCUS_ATTR}="1"] ytd-watch-flexy #primary,
      html[${YT_FOCUS_ATTR}="1"] ytd-watch-flexy #player,
      html[${YT_FOCUS_ATTR}="1"] ytd-watch-flexy #player-container-outer,
      html[${YT_FOCUS_ATTR}="1"] ytd-watch-flexy #player-container-inner,
      html[${YT_FOCUS_ATTR}="1"] ytd-watch-flexy ytd-player {
        width: 100vw !important;
        max-width: 100vw !important;
        margin: 0 !important;
        padding: 0 !important;
      }

      html[${YT_FOCUS_ATTR}="1"] ytd-watch-flexy #movie_player,
      html[${YT_FOCUS_ATTR}="1"] ytd-watch-flexy .html5-video-player,
      html[${YT_FOCUS_ATTR}="1"] ytd-watch-flexy video {
        position: fixed !important;
        inset: 0 !important;
        width: 100vw !important;
        height: 100vh !important;
        max-width: 100vw !important;
        max-height: 100vh !important;
        margin: 0 !important;
        background: #000 !important;
      }

      html[${YT_FOCUS_ATTR}="1"] ytd-watch-flexy video {
        object-fit: contain !important;
      }
    `;

    (document.head || document.documentElement).appendChild(style);
  };

  const activateYouTubeFocusMode = () => {
    if (!isYouTubePage()) {
      pushDebug("zf -> skipped_not_youtube");
      return false;
    }

    if (!isYouTubeWatchPage()) {
      pushDebug("zf -> skipped_not_watch");
      return true;
    }

    if (!getActiveYouTubeVideo()) {
      pushDebug("zf -> no_video");
      return true;
    }

    ensureYouTubeFocusStyleInjected();

    if (document.documentElement?.getAttribute(YT_FOCUS_ATTR) === "1") {
      pushDebug("zf -> yt_focus_already_on");
      return true;
    }

    document.documentElement?.setAttribute(YT_FOCUS_ATTR, "1");
    pushDebug("zf -> yt_focus_on");
    return true;
  };

  const adjustYouTubePlaybackRate = (direction, keyLabel = `z${direction > 0 ? "r" : "R"}`) => {
    if (!isYouTubePage()) {
      pushDebug(`${keyLabel} -> skipped_not_youtube`);
      return false;
    }

    const video = getActiveYouTubeVideo();
    if (!video) {
      showToast("YouTube video not found", 1200);
      pushDebug(`${keyLabel} -> no_video`);
      return true;
    }

    const rates = getYouTubeRateSteps();
    const currentRate = Number.isFinite(video.playbackRate) ? video.playbackRate : 1;

    let currentIndex = rates.findIndex((rate) => Math.abs(rate - currentRate) < 0.001);
    if (currentIndex < 0) {
      currentIndex = rates.reduce(
        (bestIndex, rate, index) => (Math.abs(rate - currentRate) < Math.abs(rates[bestIndex] - currentRate) ? index : bestIndex),
        0,
      );
    }

    const nextIndex = Math.max(0, Math.min(rates.length - 1, currentIndex + (direction > 0 ? 1 : -1)));
    const nextRate = rates[nextIndex];

    video.playbackRate = nextRate;
    showToast(`Speed ${nextRate}x`, 900);
    pushDebug(`${keyLabel} -> yt_rate_${nextRate}x`);
    return true;
  };

  const ensureYouTubeBridgeInjected = () => {
    if (!isYouTubePage()) return;
    if (document.documentElement?.hasAttribute("data-navbro-yt-bridge")) return;

    const script = document.createElement("script");
    script.textContent = `(() => {
      if (window.__navbroYtBridgeInstalled) return;
      window.__navbroYtBridgeInstalled = true;

      const qualityRank = {
        tiny: 144,
        small: 240,
        medium: 360,
        large: 480,
        hd720: 720,
        hd1080: 1080,
        hd1440: 1440,
        hd2160: 2160,
        hd2880: 2880,
        highres: 4320,
      };

      const pickNearest = (targetQuality, availableQualities) => {
        if (!Array.isArray(availableQualities) || !availableQualities.length) return null;
        if (availableQualities.includes(targetQuality)) return targetQuality;
        const targetRank = qualityRank[targetQuality] ?? 1080;
        const known = availableQualities.filter((quality) => Number.isFinite(qualityRank[quality]));
        if (!known.length) return availableQualities[0] || null;

        return known.reduce((best, quality) => {
          const candidateDistance = Math.abs(qualityRank[quality] - targetRank);
          const bestDistance = Math.abs(qualityRank[best] - targetRank);
          return candidateDistance < bestDistance ? quality : best;
        }, known[0]);
      };

      window.addEventListener("message", (event) => {
        const data = event.data;
        if (event.source !== window || !data || data.__navbro !== true || data.target !== "yt-bridge") return;

        const reply = (payload) => {
          window.postMessage(
            { __navbro: true, target: "navbro-content", requestId: data.requestId, ...payload },
            "*",
          );
        };

        try {
          if (data.command !== "toggle-quality" && data.command !== "set-quality") {
            reply({ ok: false, error: "unknown_command" });
            return;
          }

          const player = document.getElementById("movie_player");
          if (!player || typeof player.getAvailableQualityLevels !== "function" || typeof player.setPlaybackQuality !== "function") {
            reply({ ok: false, error: "no_quality_api" });
            return;
          }

          const available = player.getAvailableQualityLevels().filter((quality) => quality !== "auto" && typeof quality === "string");
          if (!available.length) {
            reply({ ok: false, error: "no_levels" });
            return;
          }

          const highQuality = String(data.payload?.highQuality || "hd1080");
          const lowQuality = String(data.payload?.lowQuality || "large");

          let target = String(data.payload?.targetQuality || "");
          if (!target) {
            const currentQuality = typeof player.getPlaybackQuality === "function" ? String(player.getPlaybackQuality() || "") : "";
            const prefersLow = currentQuality === highQuality || currentQuality === "highres" || currentQuality.startsWith("hd");
            target = prefersLow ? lowQuality : highQuality;
          }

          const chosenQuality = pickNearest(target, available);
          if (!chosenQuality) {
            reply({ ok: false, error: "no_match" });
            return;
          }

          if (typeof player.setPlaybackQualityRange === "function") {
            player.setPlaybackQualityRange(chosenQuality, chosenQuality);
          }
          player.setPlaybackQuality(chosenQuality);
          reply({ ok: true, quality: chosenQuality });
        } catch (error) {
          reply({ ok: false, error: String(error?.message || error || "unknown_error") });
        }
      });
    })();`;

    (document.documentElement || document.head || document.body).appendChild(script);
    script.remove();
    document.documentElement?.setAttribute("data-navbro-yt-bridge", "1");
  };

  const requestYouTubeBridge = (command, payload = {}) => {
    ensureYouTubeBridgeInjected();

    return new Promise((resolve) => {
      const requestId = `navbro-${Date.now()}-${Math.random().toString(16).slice(2)}`;
      const timeoutId = window.setTimeout(() => {
        window.removeEventListener("message", onMessage, true);
        resolve({ ok: false, error: "timeout" });
      }, 1200);

      const onMessage = (event) => {
        const data = event.data;
        if (event.source !== window || !data || data.__navbro !== true || data.target !== "navbro-content") return;
        if (data.requestId !== requestId) return;

        clearTimeout(timeoutId);
        window.removeEventListener("message", onMessage, true);
        resolve(data);
      };

      window.addEventListener("message", onMessage, true);
      window.postMessage({ __navbro: true, target: "yt-bridge", requestId, command, payload }, "*");
    });
  };

  const applyYouTubeQualityRequest = (keyLabel, command, payload) => {
    if (!isYouTubePage()) {
      pushDebug(`${keyLabel} -> skipped_not_youtube`);
      return false;
    }

    void requestYouTubeBridge(command, payload).then((result) => {
      if (result?.ok && typeof result.quality === "string") {
        showToast(`Quality ${result.quality}`, 1000);
        pushDebug(`${keyLabel} -> yt_quality_${result.quality}`);
        return;
      }

      const reason = String(result?.error || "unknown");
      if (reason === "no_quality_api") showToast("YouTube quality API unavailable", 1200);
      else if (reason === "no_levels") showToast("No quality levels available", 1200);
      else if (reason === "no_match") showToast("No matching quality available", 1200);
      else showToast("Failed to set quality", 1200);
      pushDebug(`${keyLabel} -> failed_${reason}`);
    });

    return true;
  };

  const toggleYouTubePreferredQuality = () => {
    const lowQuality = KEY_CONFIG.youtube?.qualityToggle?.low || "large";
    const highQuality = KEY_CONFIG.youtube?.qualityToggle?.high || "hd1080";
    return applyYouTubeQualityRequest("zq", "toggle-quality", { lowQuality, highQuality });
  };

  const jumpYouTubeQuality = () => {
    const lowQuality = KEY_CONFIG.youtube?.qualityToggle?.low || "large";
    const highQuality = KEY_CONFIG.youtube?.qualityToggle?.high || "hd1080";
    const targetQuality = KEY_CONFIG.youtube?.qualityJump || "hd1440";
    return applyYouTubeQualityRequest("zQ", "set-quality", { lowQuality, highQuality, targetQuality });
  };

  const copyTextToClipboard = async (text) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      // Fallback to legacy copy path below.
    }

    try {
      const textarea = document.createElement("textarea");
      textarea.value = text;
      textarea.setAttribute("readonly", "");
      textarea.style.position = "fixed";
      textarea.style.top = "-9999px";
      textarea.style.left = "-9999px";
      document.body.appendChild(textarea);
      textarea.focus();
      textarea.select();
      const copied = document.execCommand("copy");
      textarea.remove();
      return copied;
    } catch {
      return false;
    }
  };

  const yankCurrentUrl = () => {
    const text = window.location.href;
    void copyTextToClipboard(text).then((ok) => {
      if (ok) {
        showToast("Link copied");
      }
      pushDebug(ok ? "yy -> yank_url" : "yy -> yank_url_failed");
    });
  };

  const yankTitleAndUrl = () => {
    const text = `${document.title}\n${window.location.href}`;
    void copyTextToClipboard(text).then((ok) => {
      if (ok) {
        showToast("Title + link copied");
      }
      pushDebug(ok ? "yY -> yank_title_url" : "yY -> yank_title_url_failed");
    });
  };

  const closeQrOverlay = () => {
    if (!STATE.qrOverlayEl) return false;
    STATE.qrOverlayEl.remove();
    STATE.qrOverlayEl = null;
    pushDebug("yq -> qr_close");
    return true;
  };

  const showQrOverlayForCurrentUrl = () => {
    if (!document.body) return false;

    if (STATE.qrOverlayEl) {
      STATE.qrOverlayEl.remove();
      STATE.qrOverlayEl = null;
    }

    const url = window.location.href;
    const encodedUrl = encodeURIComponent(url);
    const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=320x320&data=${encodedUrl}`;

    const overlay = document.createElement("div");
    overlay.id = QR_OVERLAY_ID;
    overlay.style.position = "fixed";
    overlay.style.left = "0";
    overlay.style.top = "0";
    overlay.style.width = "100vw";
    overlay.style.height = "100vh";
    overlay.style.display = "flex";
    overlay.style.alignItems = "center";
    overlay.style.justifyContent = "center";
    overlay.style.background = "rgba(10, 10, 14, 0.72)";
    overlay.style.backdropFilter = "blur(1px)";
    overlay.style.zIndex = "2147483646";
    overlay.style.pointerEvents = "none";

    const card = document.createElement("div");
    card.style.display = "flex";
    card.style.flexDirection = "column";
    card.style.alignItems = "center";
    card.style.gap = "8px";
    card.style.padding = "36px";
    card.style.borderRadius = "12px";
    card.style.background = "rgba(17, 17, 17, 0.92)";
    card.style.border = "1px solid rgba(245, 245, 245, 0.35)";
    card.style.boxShadow = "0 10px 26px rgba(0, 0, 0, 0.45)";

    const image = document.createElement("img");
    image.src = qrUrl;
    image.alt = "Page URL QR";
    image.width = 320;
    image.height = 320;
    image.style.width = "320px";
    image.style.height = "320px";
    image.style.borderRadius = "8px";
    image.style.background = "#fff";

    const caption = document.createElement("div");
    caption.textContent = "Esc to close";
    caption.style.fontFamily = "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";
    caption.style.fontSize = "11px";
    caption.style.color = "rgba(245, 245, 245, 0.9)";

    card.appendChild(image);
    card.appendChild(caption);
    overlay.appendChild(card);
    document.body.appendChild(overlay);
    STATE.qrOverlayEl = overlay;

    pushDebug("yq -> qr_show");
    return true;
  };

  const navigateToUrlParent = () => {
    const url = new URL(window.location.href);
    const parts = url.pathname.split("/").filter((part) => part.length > 0);

    if (parts.length > 0) {
      parts.pop();
    }

    const parentPath = parts.length ? `/${parts.join("/")}/` : "/";
    const target = `${url.origin}${parentPath}`;
    window.location.assign(target);
  };

  const navigateToUrlRoot = () => {
    const url = new URL(window.location.href);
    const target = `${url.origin}/`;
    window.location.assign(target);
  };


  const isElementActuallyVisible = (element) => {
    if (!(element instanceof HTMLElement)) return false;
    if (!element.isConnected) return false;

    // Exclude elements that are structurally hidden.
    if (element.closest("[hidden], [inert], dialog:not([open]), template")) {
      return false;
    }

    let current = element;
    while (current && current !== document.documentElement) {
      const style = window.getComputedStyle(current);
      if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") {
        return false;
      }
      if (Number.parseFloat(style.opacity || "1") === 0) {
        return false;
      }
      current = current.parentElement;
    }

    // Hidden overlay/dialog inputs usually have no client rects.
    return element.getClientRects().length > 0;
  };

  const isImportantInput = (element) => {
    if (!(element instanceof HTMLElement)) return false;
    if (!isElementActuallyVisible(element)) return false;

    if (element instanceof HTMLTextAreaElement) {
      return !element.disabled && !element.readOnly;
    }

    if (element instanceof HTMLInputElement) {
      if (element.disabled || element.readOnly) return false;
      const type = (element.type || "text").toLowerCase();
      const blocked = new Set(["hidden", "checkbox", "radio", "button", "submit", "reset", "file", "image", "range", "color"]);
      return !blocked.has(type);
    }

    if (element.isContentEditable) {
      return true;
    }

    const role = element.getAttribute("role");
    return role === "textbox";
  };

  const getImportantInputs = () => {
    const candidates = Array.from(document.querySelectorAll("input, textarea, [contenteditable='true'], [role='textbox']"));
    return candidates.filter(isImportantInput);
  };

  const isActiveElementImportantInput = () => {
    return isImportantInput(document.activeElement);
  };

  const setInputAnchor = (element) => {
    if (STATE.inputAnchorEl && STATE.inputAnchorEl !== element) {
      STATE.inputAnchorEl.classList.remove(INPUT_ANCHOR_CLASS);
    }

    STATE.inputAnchorEl = element instanceof HTMLElement ? element : null;
    if (STATE.inputAnchorEl) {
      STATE.inputAnchorEl.classList.add(INPUT_ANCHOR_CLASS);
    }
  };

  const placeCaretAtEnd = (element) => {
    if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
      const valueLength = element.value?.length ?? 0;
      try {
        element.setSelectionRange(valueLength, valueLength);
      } catch {
        // Some input types do not support selection range.
      }
      return;
    }

    if (element instanceof HTMLElement && element.isContentEditable) {
      const selection = window.getSelection();
      if (!selection) return;

      const range = document.createRange();
      range.selectNodeContents(element);
      range.collapse(false);
      selection.removeAllRanges();
      selection.addRange(range);
    }
  };

  const focusAdjacentImportantInput = (direction, label) => {
    const inputs = getImportantInputs();
    if (!inputs.length) {
      pushDebug(`${label} -> no_input`);
      return true;
    }

    const activeIndex = inputs.indexOf(document.activeElement);
    const anchorIndex = inputs.indexOf(STATE.inputAnchorEl);
    const knownIndex = STATE.lastInputIndex ?? -1;
    const baseIndex = activeIndex >= 0 ? activeIndex : anchorIndex >= 0 ? anchorIndex : knownIndex;
    const targetIndex = (baseIndex + direction + inputs.length) % inputs.length;
    const target = inputs[targetIndex];

    target.focus();
    placeCaretAtEnd(target);
    setInputAnchor(target);
    STATE.lastInputIndex = targetIndex;
    pushDebug(`${label} -> focus_input ${targetIndex + 1}/${inputs.length}`);
    return true;
  };

  const focusNextImportantInput = () => {
    return focusAdjacentImportantInput(1, "gi");
  };

  const syncModeWithFocusedInput = () => {
    if (STATE.helpSession || STATE.tabPickerSession || STATE.mode === "pass" || STATE.mode === "hint") {
      return;
    }

    const activeEl = document.activeElement;
    const focusedInput = isImportantInput(activeEl);

    if (focusedInput) {
      setInputAnchor(activeEl);
    }

    if (focusedInput && STATE.mode !== "input") {
      clearPassOnce();
      STATE.mode = "input";
      renderModeBadge();
      pushDebug("focus -> mode_input");
      return;
    }

    if (!focusedInput && STATE.mode === "input") {
      STATE.mode = "nav";
      renderModeBadge();
      pushDebug("focus -> mode_nav");
    }
  };

  const getHintAlphabet = (mode = KEY_CONFIG.hints?.alphabetMode || "both") => {
    const leftRaw = KEY_CONFIG.hints?.alphabets?.left || "asdfqwer";
    const rightRaw = KEY_CONFIG.hints?.alphabets?.right || "jkl;uiop";
    const left = leftRaw.split("");
    const right = rightRaw.split("");

    if (mode === "left") {
      return [...new Set(left)].join("");
    }

    if (mode === "right") {
      return [...new Set(right)].join("");
    }

    // Priority: asdf + jkl; first, then qwer + uiop.
    const both = [...left.slice(0, 4), ...right.slice(0, 4), ...left.slice(4), ...right.slice(4)];
    return [...new Set(both)].join("");
  };

  const getHintTargetSelector = (action = "current") => {
    const configuredCurrent = KEY_CONFIG.hints?.selectors?.current;
    const configuredTab = KEY_CONFIG.hints?.selectors?.tab;

    if (action === "tab-bg" || action === "tab-fg") {
      return configuredTab || configuredCurrent || "a[href]";
    }

    return configuredCurrent || "a[href], button, [role='button']";
  };

  const getHintTargets = (action = "current", options = {}) => {
    const { displayCovered = !!KEY_CONFIG.hints?.displayCovered } = options;
    const selector = getHintTargetSelector(action);

    try {
      const elements = Array.from(document.querySelectorAll(selector));
      const uniqueElements = [...new Set(elements)];
      return uniqueElements.filter((element) =>
        isElementVisibleForHint(element, { displayCovered }),
      );
    } catch {
      pushDebug(`hint -> bad_selector ${selector}`);
      return [];
    }
  };

  const getHintCodeLength = (count, base) => {
    let length = 1;
    let capacity = base;

    while (count > capacity) {
      length += 1;
      capacity *= base;
    }

    return length;
  };

  const indexToHintCode = (index, alphabet, fixedLength = 1) => {
    const chars = alphabet.split("");
    const base = chars.length;

    let n = index;
    let code = "";

    do {
      code = chars[n % base] + code;
      n = Math.floor(n / base);
    } while (n > 0);

    while (code.length < fixedLength) {
      code = chars[0] + code;
    }

    return code;
  };

  const isElementOccludedForHint = (element, rect) => {
    const viewportLeft = Math.max(0, rect.left);
    const viewportTop = Math.max(0, rect.top);
    const viewportRight = Math.min(window.innerWidth, rect.right);
    const viewportBottom = Math.min(window.innerHeight, rect.bottom);

    if (viewportRight - viewportLeft < 1 || viewportBottom - viewportTop < 1) {
      return true;
    }

    const sampleRatios = [
      [0.5, 0.5],
      [0.2, 0.2],
      [0.8, 0.2],
      [0.2, 0.8],
      [0.8, 0.8],
    ];

    for (const [rx, ry] of sampleRatios) {
      const x = viewportLeft + (viewportRight - viewportLeft) * rx;
      const y = viewportTop + (viewportBottom - viewportTop) * ry;
      const topElement = document.elementFromPoint(x, y);

      if (!topElement) continue;
      if (topElement === element || element.contains(topElement)) {
        return false;
      }
    }

    return true;
  };

  const isElementVisibleForHint = (element, options = {}) => {
    const { displayCovered = !!KEY_CONFIG.hints?.displayCovered } = options;
    const rect = element.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return false;

    if (rect.bottom < 0 || rect.top > window.innerHeight || rect.right < 0 || rect.left > window.innerWidth) {
      return false;
    }

    const style = window.getComputedStyle(element);
    if (style.display === "none" || style.visibility === "hidden") return false;
    if (Number.parseFloat(style.opacity || "1") === 0) return false;

    if (!displayCovered && isElementOccludedForHint(element, rect)) {
      return false;
    }

    return true;
  };

  const clearHintSession = (options = {}) => {
    const { restoreNavMode = true } = options;
    const session = STATE.hintSession;
    if (!session) return;

    session.overlay.remove();
    STATE.hintSession = null;

    if (restoreNavMode && STATE.mode === "hint") {
      STATE.mode = "nav";
      renderModeBadge();
    }

    pushDebug("hint -> exit");
  };

  const getMatchingHintItems = (session, typed) => {
    return session.items.filter((item) => item.code.startsWith(typed));
  };

  const refreshHintSession = () => {
    const session = STATE.hintSession;
    if (!session) return;

    const typed = session.typed;
    const matches = getMatchingHintItems(session, typed);
    let visibleCount = 0;

    for (const item of session.items) {
      const isVisible = item.code.startsWith(typed);
      item.label.style.display = isVisible ? "block" : "none";

      const isExactAmbiguous =
        typed.length > 0 &&
        item.code === typed &&
        matches.some((candidate) => candidate.code.length > typed.length);
      item.label.style.outline = isExactAmbiguous ? "1px solid rgba(17, 17, 17, 0.9)" : "none";

      if (isVisible) visibleCount += 1;
    }

    if (visibleCount === 0) {
      pushDebug(`hint(${typed}) -> none`);
    }
  };

  const activateHint = (item) => {
    const session = STATE.hintSession;
    if (!session) return;

    const action = session.action || "current";
    clearHintSession();

    if (action === "tab-bg" || action === "tab-fg") {
      const href = item.element.href;
      if (!href) {
        pushDebug(`hint -> no_href ${item.code}`);
        return;
      }

      sendRuntimeMessage({
        type: "navbro.link.open_tab",
        url: href,
        active: action === "tab-fg",
      });
      pushDebug(`hint -> open_${action === "tab-fg" ? "fg" : "bg"} ${item.code}`);
      return;
    }

    item.element.focus({ preventScroll: true });
    item.element.click();
    pushDebug(`hint -> open ${item.code}`);
  };

  const startHintSession = (action = "current", options = {}) => {
    if (!document.body) return false;

    const targets = getHintTargets(action, options);
    if (!targets.length) {
      pushDebug("f -> no_targets");
      return true;
    }

    const alphabet = getHintAlphabet();
    if (!alphabet.length) {
      pushDebug("f -> no_alphabet");
      return true;
    }

    const overlay = document.createElement("div");
    overlay.style.position = "fixed";
    overlay.style.left = "0";
    overlay.style.top = "0";
    overlay.style.width = "100vw";
    overlay.style.height = "100vh";
    overlay.style.zIndex = "2147483646";
    overlay.style.pointerEvents = "none";

    const chars = alphabet.split("");
    const codeLength = getHintCodeLength(targets.length, chars.length);

    const items = targets.map((element, index) => {
      const code = indexToHintCode(index, alphabet, codeLength);
      const rect = element.getBoundingClientRect();

      const label = document.createElement("div");
      label.textContent = code;
      const centerX = rect.left + rect.width / 2;
      const bottomY = rect.bottom;

      label.style.position = "fixed";
      label.style.left = `${Math.round(centerX)}px`;
      label.style.top = `${Math.round(bottomY)}px`;
      label.style.transform = "translate(-50%, -100%)";
      label.style.padding = "2px 5px";
      label.style.borderRadius = "4px";
      label.style.background = "rgba(20, 20, 24, 0.78)";
      label.style.color = "#c9a227";
      label.style.fontFamily = "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";
      label.style.fontSize = "13px";
      label.style.fontWeight = "600";
      label.style.lineHeight = "1.2";
      label.style.textTransform = "lowercase";
      label.style.border = "1px solid rgba(255, 255, 255, 0.9)";
      label.style.boxShadow = "0 2px 6px rgba(0,0,0,0.35)";
      overlay.appendChild(label);

      return { code, element, label };
    });

    document.body.appendChild(overlay);
    STATE.hintSession = { typed: "", items, overlay, alphabet, action };
    STATE.mode = "hint";
    renderModeBadge();
    const actionLabel = action === "tab-fg" ? "T" : action === "tab-bg" ? "F" : "f";
    pushDebug(`${actionLabel} -> hint_mode (${items.length})`);
    return true;
  };

  const handleHintInput = (event) => {
    const session = STATE.hintSession;
    if (!session) return false;

    const key = event.key;
    if (key === "Escape") {
      clearHintSession();
      return true;
    }

    if (key === "Backspace") {
      session.typed = session.typed.slice(0, -1);
      refreshHintSession();
      return true;
    }

    if (key === "Enter") {
      const exact = session.items.find((item) => item.code === session.typed);
      if (exact) {
        activateHint(exact);
      }
      return true;
    }

    if (key.length !== 1) {
      return true;
    }

    const char = key.toLowerCase();
    if (!session.alphabet.includes(char)) {
      return true;
    }

    session.typed += char;
    refreshHintSession();

    const exact = session.items.find((item) => item.code === session.typed);
    if (!exact) {
      return true;
    }

    const hasLongerMatches = getMatchingHintItems(session, session.typed).some(
      (item) => item.code.length > session.typed.length,
    );

    if (!hasLongerMatches) {
      activateHint(exact);
    }

    return true;
  };

  const handleInputJumpInputOrNav = (event) => {
    if (STATE.mode !== "nav" && STATE.mode !== "input") {
      return false;
    }

    if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
      return false;
    }

    if (event.key === "]") {
      return focusAdjacentImportantInput(1, "Alt-]");
    }

    if (event.key === "[") {
      return focusAdjacentImportantInput(-1, "Alt-[");
    }

    return false;
  };

  const handleTabNavigationHotkeys = (event) => {
    const key = event.key;
    const lowerKey = key.length === 1 ? key.toLowerCase() : key;

    if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      if (lowerKey === "h" || key === ",") {
        sendRuntimeMessage({ type: "navbro.tab.prev" });
        pushDebug(`Alt-${key} -> tab_prev`);
        return true;
      }

      if (lowerKey === "l" || key === ".") {
        sendRuntimeMessage({ type: "navbro.tab.next" });
        pushDebug(`Alt-${key} -> tab_next`);
        return true;
      }

      if (key === "0") {
        sendRuntimeMessage({ type: "navbro.tab.first" });
        pushDebug("Alt-0 -> tab_first");
        return true;
      }
    }

    if (event.altKey && event.ctrlKey && !event.metaKey && !event.shiftKey) {
      if (lowerKey === "h") {
        sendRuntimeMessage({ type: "navbro.tab.prev" });
        pushDebug("Ctrl-Alt-h -> tab_prev");
        return true;
      }

      if (lowerKey === "l") {
        sendRuntimeMessage({ type: "navbro.tab.next" });
        pushDebug("Ctrl-Alt-l -> tab_next");
        return true;
      }
    }

    if (event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey) {
      if (key === "$") {
        sendRuntimeMessage({ type: "navbro.tab.last" });
        pushDebug("Alt-$ -> tab_last");
        return true;
      }

      if (lowerKey === "h" || key === "," || key === "<") {
        sendRuntimeMessage({ type: "navbro.tab.move_prev" });
        pushDebug(`Alt-Shift-${key} -> tab_move_prev`);
        return true;
      }

      if (lowerKey === "l" || key === "." || key === ">") {
        sendRuntimeMessage({ type: "navbro.tab.move_next" });
        pushDebug(`Alt-Shift-${key} -> tab_move_next`);
        return true;
      }
    }

    return false;
  };

  const handleNavInput = (event) => {
    const key = event.key;
    const lowerKey = key.length === 1 ? key.toLowerCase() : key;

    if (STATE.pendingSequence === "g") {
      if (isModifierKey(key)) {
        pushDebug(`${key.toLowerCase()}(down)`);
        return false;
      }

      if (key === "'") {
        resetPendingSequence();
        void sendRuntimeMessageWithResponse({ type: "navbro.tab.jump_previous" }).then((result) => {
          if (!result?.ok) showToast(result?.error === "no_previous_tab"
            ? "No previous tab jump available"
            : "Failed to jump to previous tab");
        });
        return true;
      }

      if (key === "g") {
        scrollToTop();
        pushDebug("g -> scroll_top, reset");
        resetPendingSequence();
        return true;
      }

      if (key === "i") {
        focusNextImportantInput();
        resetPendingSequence();
        return true;
      }

      if (key === "f") {
        sendRuntimeMessage({ type: "navbro.tab.open_after_current" });
        pushDebug("gf -> tab_open_after_current, reset");
        resetPendingSequence();
        return true;
      }

      if (key === "u") {
        navigateToUrlParent();
        pushDebug("gu -> url_parent, reset");
        resetPendingSequence();
        return true;
      }

      if (key === "U") {
        navigateToUrlRoot();
        pushDebug("gU -> url_root, reset");
        resetPendingSequence();
        return true;
      }

      if (key === "a") {
        sendRuntimeMessage({ type: "navbro.tab.audio_next" });
        pushDebug("ga -> tab_audio_next, reset");
        resetPendingSequence();
        return true;
      }

      if (key === "r") {
        sendRuntimeMessage({ type: "navbro.tab.random" });
        pushDebug("gr -> tab_random, reset");
        resetPendingSequence();
        return true;
      }

      if (key === "$") {
        sendRuntimeMessage({ type: "navbro.tab.last" });
        pushDebug("g$ -> tab_last, reset");
        resetPendingSequence();
        return true;
      }

      if (key === "_") {
        sendRuntimeMessage({ type: "navbro.tab.first" });
        pushDebug("g_ -> tab_first, reset");
        resetPendingSequence();
        return true;
      }

      pushDebug(`${key} -> none, reset`);
      resetPendingSequence();
      return true;
    }

    if (STATE.pendingSequence === "?") {
      if (isModifierKey(key)) {
        pushDebug(`${key.toLowerCase()}(down)`);
        return false;
      }

      if (key === "d") {
        toggleDebugView();
        resetPendingSequence();
        return true;
      }

      if (key === "?") {
        showHotkeysHelp();
        pushDebug("?? -> hotkeys_help, reset");
        resetPendingSequence();
        return true;
      }

      pushDebug(`${key} -> none, reset`);
      resetPendingSequence();
      return true;
    }

    if (STATE.pendingSequence === "y") {
      if (isModifierKey(key)) {
        pushDebug(`${key.toLowerCase()}(down)`);
        return false;
      }

      if (key === "y") {
        yankCurrentUrl();
        resetPendingSequence();
        return true;
      }

      if (key === "Y") {
        yankTitleAndUrl();
        resetPendingSequence();
        return true;
      }

      if (key === "q") {
        showQrOverlayForCurrentUrl();
        resetPendingSequence();
        return true;
      }

      pushDebug(`${key} -> none, reset`);
      resetPendingSequence();
      return true;
    }

    if (STATE.pendingSequence === "t") {
      if (isModifierKey(key)) {
        pushDebug(`${key.toLowerCase()}(down)`);
        return false;
      }

      if (key === "t") {
        resetPendingSequence();
        void startTabPicker();
        return true;
      }

      if (key === "d") {
        void startTabWindowPicker();
        pushDebug("td -> picker_open, reset");
        resetPendingSequence();
        return true;
      }

      if (key === "D") {
        sendRuntimeMessage({ type: "navbro.tab.detach" });
        pushDebug("tD -> tab_detach, reset");
        resetPendingSequence();
        return true;
      }

      pushDebug(`${key} -> none, reset`);
      resetPendingSequence();
      return true;
    }

    if (STATE.pendingSequence === "z") {
      if (isModifierKey(key)) {
        pushDebug(`${key.toLowerCase()}(down)`);
        return false;
      }

      if (key === "z") {
        requestTabZoom("reset");
        pushDebug("zz -> zoom_reset, reset");
        resetPendingSequence();
        return true;
      }

      if (key === "i") {
        requestTabZoom("in");
        pushDebug("zi -> zoom_in, reset");
        resetPendingSequence();
        return true;
      }

      if (key === "d") {
        requestTabZoom("out");
        pushDebug("zd -> zoom_out, reset");
        resetPendingSequence();
        return true;
      }

      if (key === "I") {
        requestTabZoom("in_strong");
        pushDebug("zI -> zoom_in_strong, reset");
        resetPendingSequence();
        return true;
      }

      if (key === "D") {
        requestTabZoom("out_strong");
        pushDebug("zD -> zoom_out_strong, reset");
        resetPendingSequence();
        return true;
      }

      if (key === "m") {
        requestTabZoom("preset_min");
        pushDebug("zm -> zoom_preset_min, reset");
        resetPendingSequence();
        return true;
      }

      if (key === "M") {
        requestTabZoom("preset_max");
        pushDebug("zM -> zoom_preset_max, reset");
        resetPendingSequence();
        return true;
      }

      if (key === "]" || key === "[") {
        const handled = adjustYouTubePlaybackRate(key === "]" ? 1 : -1, `z${key}`);
        resetPendingSequence();
        return handled;
      }

      if (key === "r") {
        adjustYouTubePlaybackRate(1);
        resetPendingSequence();
        return true;
      }

      if (key === "R") {
        adjustYouTubePlaybackRate(-1);
        resetPendingSequence();
        return true;
      }

      if (key === "q") {
        toggleYouTubePreferredQuality();
        resetPendingSequence();
        return true;
      }

      if (key === "Q") {
        jumpYouTubeQuality();
        resetPendingSequence();
        return true;
      }

      if (key === "f") {
        activateYouTubeFocusMode();
        resetPendingSequence();
        return true;
      }

      pushDebug(`${key} -> none, reset`);
      resetPendingSequence();
      return true;
    }

    if (handleTabNavigationHotkeys(event)) {
      return true;
    }

    if (event.altKey || event.metaKey) {
      return false;
    }

    if (event.ctrlKey && !event.shiftKey) {
      if (lowerKey === "d") {
        scrollByY(getPageStep(KEY_CONFIG.scroll.pageHalfStepFactor));
        pushDebug("Ctrl-d -> page_down_half");
        return true;
      }

      if (lowerKey === "u") {
        scrollByY(-getPageStep(KEY_CONFIG.scroll.pageHalfStepFactor));
        pushDebug("Ctrl-u -> page_up_half");
        return true;
      }

      if (lowerKey === "f") {
        scrollByY(getPageStep(KEY_CONFIG.scroll.pageFullStepFactor));
        pushDebug("Ctrl-f -> page_down_full");
        return true;
      }

      if (lowerKey === "b") {
        scrollByY(-getPageStep(KEY_CONFIG.scroll.pageFullStepFactor));
        pushDebug("Ctrl-b -> page_up_full");
        return true;
      }

      return false;
    }

    if (key === "'") {
      window.history.back();
      pushDebug("' -> history_back");
      return true;
    }

    if (key === "-") {
      window.history.back();
      pushDebug("- -> history_back");
      return true;
    }

    if (key === "+") {
      window.history.forward();
      pushDebug("+ -> history_forward");
      return true;
    }

    if (key === "w") {
      sendRuntimeMessage({ type: "navbro.tab.close" });
      pushDebug("w -> tab_close");
      return true;
    }

    if (key === "u") {
      sendRuntimeMessage({ type: "navbro.tab.restore" });
      pushDebug("u -> tab_restore");
      return true;
    }

    if (key === "x") {
      sendRuntimeMessage({ type: "navbro.tab.stop_loading" });
      pushDebug("x -> stop_loading");
      return true;
    }

    if (key === "i") {
      if (isActiveElementImportantInput()) {
        STATE.mode = "input";
        renderModeBadge();
        pushDebug("i -> mode_input");
        return true;
      }

      if (isImportantInput(STATE.inputAnchorEl)) {
        STATE.inputAnchorEl.focus();
        STATE.mode = "input";
        renderModeBadge();
        pushDebug("i -> mode_input(anchor)");
        return true;
      }

      pushDebug("i -> none");
      return true;
    }

    if (key === "g") {
      STATE.pendingSequence = "g";
      renderModeBadge();
      schedulePendingTimeout();
      pushDebug("g -> waiting_next");
      return true;
    }

    if (key === "z" || key === "Z") {
      STATE.pendingSequence = "z";
      renderModeBadge();
      schedulePendingTimeout();
      pushDebug("z -> waiting_next");
      return true;
    }

    if (key === "y") {
      STATE.pendingSequence = "y";
      renderModeBadge();
      schedulePendingTimeout();
      pushDebug("y -> waiting_next");
      return true;
    }

    if (key === "t") {
      STATE.pendingSequence = "t";
      renderModeBadge();
      schedulePendingTimeout();
      pushDebug("t -> waiting_next");
      return true;
    }

    if (key === "?") {
      STATE.pendingSequence = "?";
      renderModeBadge();
      schedulePendingTimeout();
      pushDebug("? -> waiting_next");
      return true;
    }

    if (key === "G") {
      scrollToBottom();
      pushDebug("G -> scroll_bottom");
      return true;
    }

    if (key === "f") {
      return startHintSession("current");
    }

    if (key === "F") {
      return startHintSession("tab-bg");
    }

    if (key === "T") {
      return startHintSession("tab-fg");
    }

    if (key === "j") {
      scrollByY(KEY_CONFIG.scroll.step);
      pushDebug("j -> scroll_down");
      return true;
    }

    if (key === "k") {
      scrollByY(-KEY_CONFIG.scroll.step);
      pushDebug("k -> scroll_up");
      return true;
    }

    if (key === "J") {
      scrollByY(KEY_CONFIG.scroll.fastStep);
      pushDebug("J -> scroll_down_fast");
      return true;
    }

    if (key === "K") {
      scrollByY(-KEY_CONFIG.scroll.fastStep);
      pushDebug("K -> scroll_up_fast");
      return true;
    }

    if (key === "/") {
      // Let Firefox handle native Find (Quick Find / find bar) directly.
      pushDebug("/ -> native_find");
      return false;
    }

    if (key.length === 1) {
      pushDebug(`${key} -> none`);
      return true;
    }

    return false;
  };

  const onKeyDown = (event) => {
    if (isSitePassthroughKey(event)) {
      resetPendingSequence();
      if (STATE.mode === "nav" && STATE.passOnceArmed) consumePassOnce(event.key);
      return;
    }

    if (STATE.helpSession) {
      const { dialog, search } = STATE.helpSession;
      // Keep help input away from page shortcuts and the navigation engine.
      event.stopImmediatePropagation();
      if (event.key === "Escape") {
        event.preventDefault();
        closeHotkeysHelp();
      } else if (event.key === "/" && document.activeElement !== search) {
        event.preventDefault();
        search.hidden = false;
        search.focus({ preventScroll: true });
      } else if ((event.key === "j" || event.key === "k") && document.activeElement !== search && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        dialog.scrollBy({ top: event.key === "j" ? KEY_CONFIG.scroll.step : -KEY_CONFIG.scroll.step, behavior: "instant" });
      } else if (event.key === "Tab") {
        event.preventDefault();
        (search.hidden ? dialog : search).focus({ preventScroll: true });
      } else if (document.activeElement !== search || event.ctrlKey || event.metaKey || event.altKey) {
        event.preventDefault();
      } else if (event.key === "Enter") {
        event.preventDefault();
      }
      return;
    }

    if (STATE.tabPickerSession) {
      handleTabPickerInput(event);
      return;
    }

    if (matchesCombo(event, KEY_CONFIG.modeToggle)) {
      event.preventDefault();
      event.stopPropagation();
      toggleMode();
      return;
    }

    if (STATE.mode === "nav" && matchesCombo(event, KEY_CONFIG.passOnceToggle)) {
      event.preventDefault();
      event.stopPropagation();
      armPassOnce();
      return;
    }

    if (event.key === "Escape" && closeQrOverlay()) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }

    if (handleTabWindowPickerInput(event)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }

    if (event.key === "Escape" && STATE.mode !== "pass") {
      event.preventDefault();
      event.stopPropagation();

      clearPassOnce();
      resetPendingSequence();
      clearHintSession({ restoreNavMode: false });

      if (STATE.mode === "input") {
        const activeEl = document.activeElement;
        if (isImportantInput(activeEl)) {
          setInputAnchor(activeEl);
        }

        if (activeEl instanceof HTMLElement) {
          activeEl.blur();
        }
      }

      if (STATE.mode !== "nav") {
        STATE.mode = "nav";
        renderModeBadge();
      }

      pushDebug("Esc -> mode_nav");
      return;
    }

    if (handleInputJumpInputOrNav(event)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }

    if (STATE.mode === "input" && handleTabNavigationHotkeys(event)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }

    if (STATE.mode === "nav" && STATE.passOnceArmed) {
      if (isModifierKey(event.key)) {
        return;
      }

      consumePassOnce(event.key);
      return;
    }

    if (STATE.mode === "pass" || STATE.mode === "input") {
      // Passthrough-like modes: ignore all keys except the mode toggle.
      return;
    }

    if (handleHintInput(event)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }

    if (handleNavInput(event)) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  const onKeyUp = (event) => {
    if (isSitePassthroughKey(event)) return;
    if (STATE.helpSession || STATE.tabPickerSession) {
      event.stopImmediatePropagation();
      return;
    }
    if (STATE.mode !== "nav") {
      return;
    }

    if (STATE.pendingSequence !== null && isModifierKey(event.key)) {
      pushDebug(`${event.key.toLowerCase()}(up)`);
    }
  };

  window.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("keyup", onKeyUp, true);
  window.addEventListener("focusin", syncModeWithFocusedInput, true);

  if (WEBEXT_RUNTIME?.storage?.onChanged?.addListener) {
    WEBEXT_RUNTIME.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== "local") return;
      const passChange = changes.indicatorPassModeVibisibility;
      const positionChange = changes.indicatorPosition;
      if (!passChange && !positionChange) return;

      applyStoredIndicatorSettings({
        passModeVibisibility: passChange ? passChange.newValue : STATE.uiSettings.passModeVibisibility,
        position: positionChange ? positionChange.newValue : STATE.uiSettings.position,
      });
    });
  }

  void loadIndicatorSettings();

  if (!mountUi()) {
    const observer = new MutationObserver(() => {
      if (mountUi()) {
        syncModeWithFocusedInput();
        observer.disconnect();
      }
    });
    observer.observe(document.documentElement || document, {
      childList: true,
      subtree: true,
    });
  } else {
    syncModeWithFocusedInput();
  }
})();
