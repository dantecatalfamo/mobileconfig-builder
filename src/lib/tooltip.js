// JS tooltip manager for [data-tip] elements.
//
// Replaces the earlier CSS-only (::after + :hover/:focus) tooltips, which
// stuck on screen: a clicked button keeps :focus, so its tip stayed up
// after the mouse moved away. Here a single fixed-position element is
// shown after a short hover delay and hidden immediately on mouse-leave,
// click/pointer-down, blur, Escape, scroll, or resize — so it can never
// outlive the pointer/focus that summoned it. A clicked element also stays
// suppressed until the pointer/focus leaves it, so the mouseover/focusin
// fired when a file dialog closes doesn't resurrect its tip. As a safety
// net the tip is self-validating: it only shows while its element is in the
// document and hovered/keyboard-focused, a watchdog drops it the moment
// that stops being true (unmount, fast tab-through, layout collapse), and
// repositions it if layout shifts.
//
// Hover shows require genuine pointer movement — not merely a mouseover.
// Layout changes can move elements under a stationary cursor and refire
// mouseover (e.g. after an import re-renders). A native file dialog also
// restores :focus on the opener (without :focus-visible) and often
// synthesizes a pointermove at the parked coordinates, which must not
// count as hover intent. Click-suppression ends on the next genuine
// leave (pointer/focus), including leaves during the dialog itself.

let tipEl = null;
let current = null;
let pendingEl = null;
let showTimer = null;
let suppressed = null;
let lastPointerMove = 0;
let lastPointerX = null;
let lastPointerY = null;
let pointerIntent = true;

function isKeyboardFocus(el) {
  if (!el) return false;
  const ae = document.activeElement;
  if (!ae || !(el === ae || el.contains(ae))) return false;
  return ae.matches(":focus-visible");
}

// True only while the element could legitimately be showing a tip: still
// in the document and either hovered or keyboard-focused. Mouse-click
// (and file-dialog-restored) :focus without :focus-visible is not enough —
// that is what left tips stuck after Import.
function isActive(el) {
  return (
    !!el && el.isConnected && (el.matches(":hover") || isKeyboardFocus(el))
  );
}

function invalidatePointerIntent() {
  pointerIntent = false;
  lastPointerMove = 0;
  lastPointerX = null;
  lastPointerY = null;
}

function ensureTip() {
  if (!tipEl) {
    tipEl = document.createElement("div");
    tipEl.id = "builder-tip";
    document.body.appendChild(tipEl);
  }
  return tipEl;
}

function hide() {
  if (showTimer) {
    clearTimeout(showTimer);
    showTimer = null;
  }
  pendingEl = null;
  current = null;
  if (tipEl) {
    tipEl.style.opacity = "0";
    tipEl.style.display = "none";
  }
}

function positionTip(el) {
  const r = el.getBoundingClientRect();
  const tw = tipEl.offsetWidth;
  const th = tipEl.offsetHeight;
  let left =
    el.getAttribute("data-tip-align") === "end"
      ? r.right - tw
      : r.left + r.width / 2 - tw / 2;
  left = Math.max(8, Math.min(left, window.innerWidth - tw - 8));
  let top = r.bottom + 6;
  if (top + th > window.innerHeight - 8) top = r.top - th - 6;
  tipEl.style.left = `${left}px`;
  tipEl.style.top = `${top}px`;
}

function show(el) {
  const text = el.getAttribute("data-tip");
  if (!text || !isActive(el)) return;
  const tip = ensureTip();
  tip.textContent = text;
  tip.style.visibility = "hidden";
  tip.style.display = "block";
  positionTip(el);
  tip.style.visibility = "visible";
  tip.style.opacity = "1";
  current = el;
}

function scheduleShow(el) {
  if (el === suppressed) return;
  suppressed = null;
  pendingEl = el;
  if (showTimer) clearTimeout(showTimer);
  showTimer = setTimeout(() => {
    showTimer = null;
    pendingEl = null;
    show(el);
  }, 250);
}

function tipTarget(e) {
  return e.target instanceof Element ? e.target.closest("[data-tip]") : null;
}

// A genuine leave (pointer/focus moving elsewhere, including out of the
// window) ends click suppression. Dialog-period leaves fire while the
// window is unfocused, so hasFocus must not gate this — otherwise
// suppression wedges on the opener button forever and scheduleShow
// refuses its tip outright. Resurrection on dialog close is already
// prevented by the other gates: blur invalidates pointer intent (a
// mouseover then needs a genuine move), focusin only summons for
// :focus-visible, and show() revalidates hover/keyboard-focus.
function maybeClearSuppressed(el, relatedTarget) {
  if (suppressed !== el) return;
  if (relatedTarget instanceof Node && el.contains(relatedTarget)) return;
  suppressed = null;
}

export function initTooltips() {
  if (window.__builderTooltipsInit) return;
  window.__builderTooltipsInit = true;

  document.addEventListener(
    "mouseover",
    e => {
      const el = tipTarget(e);
      if (!el || el === current) return;
      // No recent genuine pointer movement means this mouseover came from
      // layout, a file-dialog close, or a parked cursor — ignore it.
      if (!pointerIntent || Date.now() - lastPointerMove > 250) return;
      scheduleShow(el);
    },
    true,
  );
  document.addEventListener(
    "pointermove",
    e => {
      const x = e.clientX;
      const y = e.clientY;
      if (lastPointerX != null) {
        const dx = x - lastPointerX;
        const dy = y - lastPointerY;
        if (dx * dx + dy * dy >= 16) pointerIntent = true;
      }
      // While intent is absent keep the anchor fixed so slow, precise
      // movement accumulates toward the threshold — per-event deltas
      // alone would never recover intent for gentle movers.
      if (pointerIntent || lastPointerX == null) {
        lastPointerX = x;
        lastPointerY = y;
      }
      if (pointerIntent) lastPointerMove = Date.now();
    },
    { capture: true, passive: true },
  );
  document.addEventListener(
    "mouseout",
    e => {
      const el = tipTarget(e);
      if (
        el &&
        !(e.relatedTarget instanceof Node && el.contains(e.relatedTarget))
      ) {
        if (current === el || pendingEl === el) hide();
        maybeClearSuppressed(el, e.relatedTarget);
      }
    },
    true,
  );
  document.addEventListener(
    "focusin",
    e => {
      const el = tipTarget(e);
      // Click / file-dialog restore focuses the opener without
      // :focus-visible; only keyboard focus should summon a tip this way.
      if (el && isKeyboardFocus(el)) scheduleShow(el);
    },
    true,
  );
  document.addEventListener(
    "focusout",
    e => {
      const el = tipTarget(e);
      if (
        el &&
        !(e.relatedTarget instanceof Node && el.contains(e.relatedTarget))
      ) {
        if (current === el || pendingEl === el) hide();
        maybeClearSuppressed(el, e.relatedTarget);
      }
    },
    true,
  );
  // Clicking (or otherwise pressing) a button dismisses its tip at once and
  // suppresses it until the pointer/focus leaves — this covers the
  // mouseover/focusin refired when a file dialog opened by the button
  // closes, which would otherwise resurrect the tip under a parked mouse.
  document.addEventListener(
    "pointerdown",
    e => {
      const el = tipTarget(e);
      if (el) {
        suppressed = el;
        hide();
      }
    },
    true,
  );
  // Keyboard activation (Enter/Space) fires click without pointerdown.
  document.addEventListener(
    "click",
    e => {
      const el = tipTarget(e);
      if (el) {
        suppressed = el;
        hide();
      }
    },
    true,
  );
  document.addEventListener("keydown", e => {
    if (e.key === "Escape") hide();
  });
  document.addEventListener("scroll", hide, true);
  window.addEventListener("resize", hide);
  window.addEventListener("blur", () => {
    hide();
    invalidatePointerIntent();
  });
  // Returning from a file dialog: drop anything that raced in during the
  // focus transition. Hover still needs a real move; keyboard focus-visible
  // can reschedule via focusin.
  window.addEventListener("focus", hide);
  // Watchdog + unmount observer: drop a tip (or pending show) whose element
  // is no longer hovered/keyboard-focused/connected — paths the events
  // above can miss — and keep a live tip glued to its element across
  // layout shifts. Newly inserted [data-tip] nodes under the pointer
  // (import re-render) also invalidate hover intent so a parked cursor
  // doesn't inherit a tip.
  setInterval(() => {
    if (pendingEl && !isActive(pendingEl)) hide();
    else if (current) {
      if (!isActive(current)) hide();
      else positionTip(current);
    }
  }, 400);
  new MutationObserver(mutations => {
    if (
      (current && !current.isConnected) ||
      (pendingEl && !pendingEl.isConnected)
    ) {
      hide();
    }
    for (const m of mutations) {
      for (const n of m.addedNodes) {
        if (!(n instanceof Element)) continue;
        const tips = [
          ...(n.matches("[data-tip]") ? [n] : []),
          ...n.querySelectorAll("[data-tip]"),
        ];
        // Only a newly inserted tip node that landed under the pointer
        // (import re-render) can inherit a stale hover — insertions
        // elsewhere shouldn't kill a legitimately showing tip.
        if (
          tips.some(
            t =>
              t.matches(":hover") ||
              t === current ||
              t === pendingEl ||
              (current && t.contains(current)) ||
              (pendingEl && t.contains(pendingEl)),
          )
        ) {
          invalidatePointerIntent();
          hide();
          return;
        }
      }
    }
  }).observe(document.body, { childList: true, subtree: true });
}
