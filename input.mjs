import { TextSelection } from '@tiptap/pm/state';
import { deleteEmptyListParent } from './formatting.mjs';

// Physical keys and touch controls share the same IME gate. During composition
// keep only the most recent command and let WebKit commit its text first.
export function createEditorInput({ runAction, followCaret }) {
  let composing = false,
    pendingAction = null;

  function requestAction(view, action) {
    if (composing || view.composing) {
      pendingAction = action;
      return;
    }
    return runAction(action);
  }
  function handleBackspace(view, event) {
    if (event.isComposing || composing || view.composing) return false;
    if (!deleteEmptyListParent(view)) return false;
    event.preventDefault();
    return true;
  }
  function handleKeyDown(view, event) {
    if (event.key === 'Backspace') return handleBackspace(view, event);
    if (event.key !== 'Tab' || event.isComposing) return false;
    event.preventDefault();
    requestAction(view, event.shiftKey ? 'outdent' : 'indent');
    return true;
  }
  function trackInput() {
    followCaret();
    return false;
  }
  const handleDOMEvents = {
    beforeinput(view, event) {
      if (event.inputType !== 'deleteContentBackward' || !event.cancelable) return false;
      return handleBackspace(view, event);
    },
    input: trackInput,
    compositionstart() {
      composing = true;
      return trackInput();
    },
    compositionupdate: trackInput,
    compositionend(view) {
      composing = false;
      setTimeout(() => {
        if (pendingAction) {
          const action = pendingAction;
          pendingAction = null;
          requestAction(view, action);
        }
        followCaret();
      }, 30);
      return false;
    },
  };
  return {
    editorProps: {
      handleScrollToSelection() {
        followCaret();
        return true;
      },
      handleDOMEvents,
      handleKeyDown,
    },
    cancelPendingAction() {
      pendingAction = null;
    },
    bindToolbar(editor, toolbar, buttons) {
      bindGestures(
        toolbar,
        buttons,
        (action) => requestAction(editor.view, action),
        () => {
          if (!composing && !editor.view.composing) syncToolbarSelection(editor);
        },
      );
    },
  };
}

// iOS can display a moved caret before the editor receives selectionchange.
function syncToolbarSelection(editor) {
  const selection = window.getSelection(),
    dom = editor.view.dom;
  if (
    !selection?.anchorNode ||
    !dom.contains(selection.anchorNode) ||
    !dom.contains(selection.focusNode)
  )
    return;
  try {
    const anchor = editor.view.posAtDOM(selection.anchorNode, selection.anchorOffset);
    const head = editor.view.posAtDOM(selection.focusNode, selection.focusOffset);
    if (anchor !== editor.state.selection.anchor || head !== editor.state.selection.head)
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(editor.state.doc, anchor, head)),
      );
  } catch {}
}

function bindGestures(toolbar, buttons, requestAction, syncSelection) {
  let drag = null,
    suppressClickUntil = 0;
  function finishDrag() {
    drag = null;
    toolbar.classList.remove('swiping');
    delete toolbar.dataset.gesture;
  }
  toolbar.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    syncSelection();
    e.preventDefault();
    suppressClickUntil = 0;
    drag = { x: e.clientX, y: e.clientY, id: e.pointerId, moved: false };
  });
  toolbar.addEventListener('pointermove', (e) => {
    if (!drag || drag.id !== e.pointerId) return;
    const dx = e.clientX - drag.x,
      dy = e.clientY - drag.y;
    if (Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy)) {
      drag.moved = true;
      toolbar.setPointerCapture(e.pointerId);
      toolbar.classList.add('swiping');
      toolbar.dataset.gesture = dx > 0 ? 'right' : 'left';
    }
  });
  toolbar.addEventListener('pointerup', (e) => {
    if (!drag || drag.id !== e.pointerId) return;
    const { x, y, moved } = drag;
    finishDrag();
    if (!moved) return;
    suppressClickUntil = performance.now() + 400;
    const dx = e.clientX - x,
      dy = e.clientY - y;
    if (Math.abs(dx) >= 24 && Math.abs(dx) > Math.abs(dy) * 1.2)
      requestAction(dx > 0 ? 'indent' : 'outdent');
  });
  toolbar.addEventListener('pointercancel', () => {
    finishDrag();
    suppressClickUntil = performance.now() + 400;
  });
  toolbar.addEventListener(
    'click',
    (e) => {
      if (performance.now() < suppressClickUntil) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    },
    true,
  );
  toolbar.addEventListener('mousedown', (e) => e.preventDefault());
  for (const button of buttons)
    button.addEventListener('click', () => requestAction(button.dataset.action));
}
