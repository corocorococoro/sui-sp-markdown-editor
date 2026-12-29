// All positions are CSS pixels in the layout viewport, including iOS pan.
const keyboardThreshold = 120;

export function toolbarLayout(keyboard, offset, height, barHeight) {
  const gap = keyboard > keyboardThreshold ? 0 : 8;
  const barTop = Math.max(offset, offset + height - barHeight - gap);
  return { barTop, space: offset + height - barTop + 12 };
}

export function visibleBounds({ mobile, offset, height, toolbarTop, sheet, headerBottom }, target) {
  // The caret needs extra room for IME text. The marker can use the full track.
  const track = target === 'track';
  const inset = track ? 8 : 12;
  const clearance = track ? 8 : 28;
  return {
    top: Math.max(offset + inset, mobile ? sheet.top + inset : track ? headerBottom + inset : 0),
    bottom: Math.min(
      toolbarTop - clearance,
      offset + height - clearance,
      mobile ? sheet.bottom - inset : Infinity,
    ),
  };
}

export function caretScroll({ top, bottom }, rect, lineHeight) {
  const padding = Math.max(4, (lineHeight - (rect.bottom - rect.top)) / 2 || 0);
  if (rect.bottom + padding > bottom) return rect.bottom + padding - bottom;
  if (rect.top - padding < top) return rect.top - padding - top;
  return 0;
}

export function trackThumb(trackHeight, clientHeight, scrollHeight, scrollTop) {
  const range = scrollHeight - clientHeight;
  if (range <= 1 || trackHeight < 32) return null;
  const height = Math.min(trackHeight, Math.max(28, (trackHeight * clientHeight) / scrollHeight));
  const progress = Math.max(0, Math.min(1, scrollTop / range));
  return { height, offset: progress * (trackHeight - height) };
}

export function attachViewport(editor, mobileLayout) {
  const sheet = document.querySelector('.workspace');
  const toolbar = document.querySelector('.toolbar');
  const header = document.querySelector('.topbar');
  const wrap = document.querySelector('.toolbar-wrap');
  function measure(target) {
    const v = window.visualViewport;
    const mobile = mobileLayout.matches;
    const rect = sheet.getBoundingClientRect();
    const bounds = visibleBounds(
      {
        mobile,
        offset: v?.offsetTop || 0,
        height: v?.height || innerHeight,
        toolbarTop: toolbar.getBoundingClientRect().top,
        sheet: rect,
        headerBottom: !mobile && target === 'track' ? header.getBoundingClientRect().bottom : 0,
      },
      target,
    );
    return { ...bounds, mobile, right: rect.right };
  }
  let caretFrame = 0,
    caretRetries = [],
    caretWatch = 0,
    caretPaused = false;
  function scheduleCaret() {
    // Coalesce events without postponing the check while IME events keep arriving.
    if (!caretFrame)
      caretFrame = requestAnimationFrame(() => {
        caretFrame = 0;
        keepCaretVisible();
      });
  }
  function followCaret(resume = true) {
    if (resume) caretPaused = false;
    scheduleCaret();
    caretRetries.forEach(clearTimeout);
    // WebKit can reveal a selection after the input event and keyboard animation.
    caretRetries = [80, 220, 500].map((delay) => setTimeout(scheduleCaret, delay));
  }
  function caretRect() {
    // During composition, the DOM selection can be ahead of ProseMirror's state.
    // Read its geometry without changing the selection or committing the IME.
    const selection = window.getSelection(),
      node = selection?.focusNode;
    if (node && editor.view.dom.contains(node)) {
      const range = document.createRange();
      range.setStart(node, selection.focusOffset);
      range.collapse(true);
      let rect = Array.from(range.getClientRects()).find((r) => r.height > 0);
      if (rect) return rect;
      if (node.nodeType === Node.TEXT_NODE && node.length) {
        const offset = selection.focusOffset;
        range.setStart(node, Math.max(0, offset - 1));
        range.setEnd(node, offset || 1);
        const rects = Array.from(range.getClientRects());
        rect = offset ? rects.at(-1) : rects[0];
        if (rect?.height) return rect;
      }
    }
    try {
      return editor.view.coordsAtPos(editor.state.selection.head);
    } catch {
      return null;
    }
  }
  function keepCaretVisible() {
    if (!editor?.isFocused || caretPaused) return;
    const v = window.visualViewport;
    if (v && v.scale > 1.05) return;
    const { top, bottom, mobile } = measure('caret');
    if (bottom - top < 45) return;
    // Reserve enough scrollable space even at the very end of a short document.
    const room =
      Math.ceil(
        Math.max(0, Math.max(innerHeight, document.documentElement.clientHeight) - bottom) + 96,
      ) + 'px';
    if (!mobile && document.documentElement.style.getPropertyValue('--caret-room') !== room)
      document.documentElement.style.setProperty('--caret-room', room);
    const rect = caretRect();
    if (!rect) return;
    const delta = caretScroll(
      { top, bottom },
      rect,
      parseFloat(getComputedStyle(editor.view.dom).lineHeight),
    );
    if (Math.abs(delta) > 1)
      (mobile ? sheet : window).scrollBy({ top: delta, left: 0, behavior: 'instant' });
  }
  const scrollPosition = document.querySelector('#scroll-position'),
    scrollThumb = scrollPosition.firstElementChild;
  let scrollPositionFrame = 0;
  function scheduleScrollPosition() {
    if (scrollPositionFrame) return;
    scrollPositionFrame = requestAnimationFrame(() => {
      scrollPositionFrame = 0;
      updateScrollPosition();
    });
  }
  function updateScrollPosition() {
    const { top, bottom, mobile, right } = measure('track');
    const scroller = mobile ? sheet : document.scrollingElement;
    const height = bottom - top;
    const thumb = trackThumb(
      height,
      scroller.clientHeight,
      scroller.scrollHeight,
      scroller.scrollTop,
    );
    scrollPosition.hidden = !thumb;
    if (!thumb) return;
    // A visual marker only: do not steal taps, selection or Japanese composition.
    scrollPosition.style.cssText =
      'top:' +
      top +
      'px;left:' +
      (mobile ? right - 7 : document.documentElement.clientWidth - 7) +
      'px;height:' +
      height +
      'px';
    scrollThumb.style.height = thumb.height + 'px';
    scrollThumb.style.transform = 'translateY(' + thumb.offset + 'px)';
  }
  const scrollSizeObserver = new ResizeObserver(scheduleScrollPosition);
  scrollSizeObserver.observe(sheet);
  scrollSizeObserver.observe(editor.view.dom);
  sheet.addEventListener('scroll', scheduleScrollPosition, { passive: true });
  window.addEventListener('scroll', scheduleScrollPosition, { passive: true });
  editor.on('update', scheduleScrollPosition);
  function updateViewport() {
    const v = window.visualViewport;
    const height = v?.height || innerHeight,
      offset = v?.offsetTop || 0;

    const keyboard = Math.max(0, innerHeight - height - offset);
    document.documentElement.style.setProperty('--keyboard', keyboard + 'px');
    document.documentElement.style.setProperty('--visible-height', height + 'px');
    document.documentElement.style.setProperty('--viewport-top', offset + 'px');
    document.body.classList.toggle('keyboard-open', keyboard > keyboardThreshold);
    // Position from the visible viewport, including iOS's panned visual viewport.

    if (mobileLayout.matches) {
      const { barTop, space } = toolbarLayout(
        keyboard,
        offset,
        height,
        wrap.getBoundingClientRect().height,
      );
      wrap.style.top = barTop + 'px';
      document.documentElement.style.setProperty('--toolbar-space', space + 'px');
    } else wrap.style.removeProperty('top');
    followCaret(false);
    scheduleScrollPosition();
  }
  window.visualViewport?.addEventListener('resize', updateViewport);
  window.visualViewport?.addEventListener('scroll', updateViewport);
  window.addEventListener('resize', updateViewport);
  mobileLayout.addEventListener('change', updateViewport);
  editor.on('focus', () => {
    document.body.classList.add('writing');
    caretPaused = false;
    updateViewport();
    clearInterval(caretWatch);
    // Keep following while typing, including layout shifts with no input event.
    caretWatch = setInterval(() => {
      if (!document.hidden) scheduleCaret();
    }, 120);
  });
  editor.on('blur', () => {
    document.body.classList.remove('writing');
    clearInterval(caretWatch);
  });
  sheet.addEventListener(
    'touchmove',
    () => {
      caretPaused = true;
    },
    { passive: true },
  );
  sheet.addEventListener(
    'wheel',
    () => {
      caretPaused = true;
    },
    { passive: true },
  );
  document.addEventListener('selectionchange', () => {
    if (editor?.isFocused && window.getSelection()?.isCollapsed) followCaret();
  });
  updateViewport();
  return { followCaret, scheduleScrollPosition };
}
