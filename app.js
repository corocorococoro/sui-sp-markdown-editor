import { bindMarkdownFiles, download } from './markdown.mjs';
import { createNotebook } from './notes.mjs';
import { attachViewport } from './viewport.mjs';
import { Editor, getSchema } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { Markdown } from '@tiptap/markdown';
import Placeholder from '@tiptap/extension-placeholder';
import { EditorState, TextSelection } from '@tiptap/pm/state';
import { currentListType, formatDocument } from './formatting.mjs';
import { createEditorInput } from './input.mjs';
const $ = (s) => document.querySelector(s);
const version = '__SUI_VERSION__';
$('#app-version').textContent = version;
$('.brand').setAttribute('aria-label', 'すい ' + version + ' ホーム');
// iOS otherwise zooms the entire page when focusing small editable text.
// Safari keeps user-initiated pinch zoom available independently of this limit.
const isiOS =
  /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
if (isiOS) {
  const viewportMeta = $('meta[name="viewport"]');
  viewportMeta.content += ', maximum-scale=1';
}
const key = 'sui-notes-v1';
const zoomKey = 'sui-display-zoom-v1',
  zoomSteps = [75, 80, 90, 100, 110, 125, 150, 175, 200];
let displayZoom = 100;
try {
  const saved = Number(localStorage.getItem(zoomKey));
  if (zoomSteps.includes(saved)) displayZoom = saved;
} catch {}
function renderZoom() {
  document.documentElement.style.setProperty('--text-scale', displayZoom / 100);
  $('#zoom-reset').textContent = displayZoom + '%';
  $('#zoom-reset').setAttribute('aria-label', '文字サイズ ' + displayZoom + '%。100%に戻す');
  $('#zoom-out').disabled = displayZoom === zoomSteps[0];
  $('#zoom-in').disabled = displayZoom === zoomSteps.at(-1);
}
renderZoom();
const mobileLayout = matchMedia('(max-width:700px), (max-height:500px) and (pointer:coarse)');
const appMode = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
document.documentElement.classList.toggle('app-mode', appMode);
const intro =
  '# はじめてのノート\n\nふと思いついたことを、すいすいと。\n\n文章をタップして、そのまま書きはじめられます。改行すれば次の行へ。ことばの流れを止めずに書いてみてください。\n\n## 書きながら、整える。\n\nキーボードの上のバーを、右に短くスワイプすると箇条書きに。見出しは H をタップするだけ。\n\n- 改行すると、次の項目へ\n- 空の項目で改行すると、本文に戻る\n\nこの文章は消して、自由に使ってください。';
const extensions = [
  StarterKit.configure({ heading: { levels: [1, 2, 3] }, link: { openOnClick: false } }),
  Markdown,
  Placeholder.configure({ placeholder: 'ここから、書きはじめる。' }),
];
const schema = getSchema(extensions);
const notebook = createNotebook({
  schema,
  intro,
  read: () => localStorage.getItem(key),
  write: (raw) => localStorage.setItem(key, raw),
});
const { notes, current } = notebook;
let persistTimer,
  editor,
  toastTimer,
  docDirty = false,
  saveState = 'saved';
function toast(message) {
  $('#toast').textContent = message;
  $('#toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($('#toast').hidden = true), 2300);
}
function setSaveStatus(state) {
  if (saveState === state) return;
  saveState = state;
  $('#save-status').innerHTML =
    state === 'error' ? '保存できません' : '<i></i>' + (state === 'saving' ? '保存中' : '保存済み');
}
function showStorageProblem() {
  const { kind, raw } = notebook.problem;
  setSaveStatus('error');
  $('#storage-help').hidden = false;
  $('#storage-message').textContent =
    kind === 'conflict'
      ? '別の画面で保存データが更新されました。上書きを止めています。この画面の編集は書き出してから、最新データを読み直してください。'
      : '保存データの一部を読み込めませんでした。読み取れたノートは表示し、元データの上書きを止めています。元データを書き出して保管してください。';
  $('#download-stored').disabled = raw === null;
  if (!document.querySelector('dialog[open]')) $('#storage-dialog').showModal();
}
function persist() {
  clearTimeout(persistTimer);
  sync();
  const wasBlocked = Boolean(notebook.problem);
  const ok = notebook.save();
  setSaveStatus(ok ? 'saved' : 'error');
  if (!wasBlocked && notebook.problem) showStorageProblem();
  return ok;
}
function titleFromDoc() {
  function firstText(node) {
    if (node.isTextblock) return node.textContent.trim();
    for (let i = 0; i < node.childCount; i++) {
      const text = firstText(node.child(i));
      if (text) return text;
    }
    return '';
  }
  return firstText(editor.state.doc).slice(0, 48) || '無題のノート';
}
function renderNotes() {
  const nav = $('#notes');
  nav.replaceChildren();
  for (const note of notes) {
    const row = document.createElement('div');
    row.className = 'note-button' + (note === current() ? ' active' : '');
    const b = document.createElement('button');
    b.style.cssText =
      'display:flex;align-items:center;gap:12px;min-width:0;flex:1;text-align:left;padding:0';
    const icon = document.createElement('span');
    icon.className = 'note-icon';
    icon.textContent = '▤';
    const name = document.createElement('span');
    name.className = 'note-name';
    name.textContent = note.title;
    b.append(icon, name);
    b.onclick = () => switchNote(note);
    row.append(b);
    if (notes.length > 1) {
      const del = document.createElement('button');
      del.className = 'note-delete';
      del.textContent = '×';
      del.setAttribute('aria-label', note.title + 'を削除');
      del.onclick = () => deleteNote(note);
      row.append(del);
    }
    nav.append(row);
  }
  $('#crumb').textContent = current().title;
}
function sync(force = false) {
  if (!force && !docDirty) return;
  current().content = editor.getJSON();
  delete current().markdown;
  const title = titleFromDoc();
  if (current().title !== title) {
    current().title = title;
    renderNotes();
  }
  $('#count').textContent = editor.getText().replace(/\s/g, '').length.toLocaleString() + ' 文字';
  docDirty = false;
}
function queueSave() {
  docDirty = true;
  setSaveStatus(notebook.problem ? 'error' : 'saving');
  clearTimeout(persistTimer);
  if (notebook.problem) return;
  // Serialize and count a long document once after a short typing pause.
  persistTimer = setTimeout(() => {
    if (!persist()) toast('保存できません。書き出して保管してください。');
  }, 350);
}
// Keep reading positions local to this tab, outside the saved note and conflict checks.
const readingPositions = new WeakMap();
function noteScroller() {
  return mobileLayout.matches ? $('.workspace') : document.scrollingElement;
}
function leaveNote() {
  // Capture pending text now and persist only once, after the selection changes.
  clearTimeout(persistTimer);
  sync();
  input.cancelPendingAction();
  const scroller = noteScroller();
  readingPositions.set(current(), {
    top: Math.max(0, scroller.scrollTop),
    height: scroller.scrollHeight,
    width: scroller.clientWidth,
    zoom: displayZoom,
    head: editor.state.selection.head,
  });
}
function openNote() {
  const n = current();
  const saved = readingPositions.get(n);
  editor.commands.setContent(n.content || n.markdown || '', {
    contentType: n.content ? 'json' : 'markdown',
  });
  // Rebuild the history separately for every document. Only restore a caret, never a range.
  const { schema, doc, plugins } = editor.state;
  const selection = saved
    ? TextSelection.near(doc.resolve(Math.min(saved.head, doc.content.size)))
    : undefined;
  editor.view.updateState(EditorState.create({ schema, doc, plugins, selection }));
  sync(true);
  renderNotes();
  persist();
  closeNotes();
  updateUI();
  const scroller = noteScroller();
  const reflow = saved && (saved.width !== scroller.clientWidth || saved.zoom !== displayZoom);
  scroller.scrollTop = saved ? saved.top * (reflow ? scroller.scrollHeight / saved.height : 1) : 0;
  viewport.scheduleScrollPosition();
}
function switchNote(note) {
  if (note === current()) {
    closeNotes();
    return;
  }
  leaveNote();
  notebook.select(note);
  openNote();
}
function newNote(markdown = '', content = null) {
  leaveNote();
  notebook.create(markdown, content);
  openNote();
  editor.commands.focus('start');
}
function deleteNote(note) {
  if (!confirm('「' + note.title + '」を削除しますか？')) return;
  const removingCurrent = note === current();
  if (removingCurrent) leaveNote();
  notebook.remove(note);
  if (removingCurrent) openNote();
  else {
    renderNotes();
    persist();
  }
}
const toolbarButtons = Array.from(document.querySelectorAll('[data-action]'));
const headingIcon = $('.heading-icon');
let uiFrame = 0,
  shownHeading = -1;
function updateUI() {
  if (!editor || uiFrame) return;
  uiFrame = requestAnimationFrame(() => {
    uiFrame = 0;
    const list = currentListType(editor),
      level = editor.getAttributes('heading').level || 0,
      bold = editor.isActive('bold');
    for (const button of toolbarButtons) {
      const a = button.dataset.action;
      const active =
        a === 'heading'
          ? level > 0
          : a === 'bullet'
            ? list === 'bulletList'
            : a === 'ordered'
              ? list === 'orderedList'
              : a === 'bold'
                ? bold
                : false;
      const pressed = String(active);
      if (button.getAttribute('aria-pressed') !== pressed) {
        button.classList.toggle('active', active);
        button.setAttribute('aria-pressed', pressed);
      }
      if (a === 'undo') {
        const disabled = !editor.can().undo();
        if (button.disabled !== disabled) button.disabled = disabled;
      }
    }
    if (shownHeading !== level) {
      headingIcon.innerHTML = level ? 'H<span>' + level + '</span>' : 'H';
      shownHeading = level;
    }
    viewport.followCaret();
  });
}
function runAction(action) {
  const ok =
    action === 'undo'
      ? editor.chain().focus().undo().run()
      : formatDocument(editor, action, editor.chain().focus());
  if (!ok && !editor.state.selection.empty && action !== 'undo')
    toast('選択範囲を短くしてお試しください');
  else if (!ok && action === 'indent') toast('このリストの先頭項目は、一段下げられません');
  updateUI();
  return ok;
}
let viewport;
const input = createEditorInput({ runAction, followCaret: () => viewport?.followCaret() });
editor = new Editor({
  element: $('#editor'),
  extensions,
  content: current().content || current().markdown || '',
  contentType: current().content ? 'json' : 'markdown',
  editorProps: {
    attributes: {
      'aria-label': 'ノート本文',
      role: 'textbox',
      'aria-multiline': 'true',
      spellcheck: 'false',
    },
    ...input.editorProps,
  },
  onUpdate: queueSave,
  onTransaction: updateUI,
});
input.bindToolbar(editor, $('.toolbar'), toolbarButtons);
viewport = attachViewport(editor, mobileLayout);
$('#new-note').onclick = () => newNote();
function changeZoom(next) {
  if (!zoomSteps.includes(next) || next === displayZoom) return;
  // Change only presentation; leave selection, IME and the document untouched.
  const sheet = $('.workspace'),
    mobile = mobileLayout.matches;
  const top = mobile ? sheet.getBoundingClientRect().top : 0;
  const anchor = Array.from(editor.view.dom.children).find(
    (e) => e.getBoundingClientRect().bottom > top,
  );
  const before = anchor?.getBoundingClientRect();
  displayZoom = next;
  renderZoom();
  if (!editor.isFocused && before) {
    const after = anchor.getBoundingClientRect();
    const fraction = Math.max(0, Math.min(1, (top - before.top) / before.height));
    (mobile ? sheet : window).scrollBy({
      top: after.top + fraction * after.height - (before.top + fraction * before.height),
      behavior: 'instant',
    });
  }
  try {
    localStorage.setItem(zoomKey, String(displayZoom));
  } catch {
    toast('文字サイズは、この画面を閉じるまで適用されます');
  }
  viewport.followCaret(false);
  viewport.scheduleScrollPosition();
}
for (const id of ['zoom-out', 'zoom-in', 'zoom-reset']) {
  const button = $('#' + id);
  button.addEventListener('pointerdown', (e) => {
    if (e.button === 0) e.preventDefault();
  });
  button.onclick = () =>
    changeZoom(
      id === 'zoom-reset'
        ? 100
        : zoomSteps[zoomSteps.indexOf(displayZoom) + (id === 'zoom-in' ? 1 : -1)],
    );
}
function closeNotes() {
  document.body.classList.remove('notes-open');
  $('#scrim').hidden = true;
}
$('#toggle-notes').onclick = () => {
  document.body.classList.add('notes-open');
  $('#scrim').hidden = false;
};
$('#scrim').onclick = closeNotes;
for (const id of ['help', 'help-side'])
  $('#' + id).onclick = () => {
    closeNotes();
    $('#help-dialog').showModal();
  };
$('#start-writing').onclick = () => {
  $('#help-dialog').close();
  editor.commands.focus();
};
document
  .querySelectorAll('.dialog-close')
  .forEach((b) => (b.onclick = () => b.closest('dialog').close()));
document.querySelectorAll('dialog').forEach((d) =>
  d.addEventListener('click', (e) => {
    if (e.target === d) {
      const r = d.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
        d.close();
    }
  }),
);
bindMarkdownFiles({ editor, current, newNote, sync, toast });
$('#storage-help').onclick = showStorageProblem;
$('#download-stored').onclick = () => {
  const raw = notebook.problem?.raw;
  if (typeof raw === 'string') download(raw, 'sui-original-data.json');
};
$('#download-local').onclick = () => {
  sync();
  download(JSON.stringify(notebook.snapshot(), null, 2), 'sui-current-notes.json');
};
$('#reload-storage').onclick = () => {
  if (docDirty || notebook.hasUnsavedNotes()) {
    if (!confirm('この画面の未保存の編集は失われます。必要な文章を書き出しましたか？')) return;
  }
  location.reload();
};
window.addEventListener('storage', (e) => {
  if ((e.key !== key && e.key !== null) || notebook.problem) return;
  notebook.checkStorage(e.newValue);
  if (notebook.problem) showStorageProblem();
});
window.addEventListener('pagehide', () => persist());
document.addEventListener('visibilitychange', () => {
  if (document.hidden) persist();
});
if (appMode) $('#install-help').hidden = true;
renderNotes();
sync(true);
persist();
updateUI();
if (notebook.problem) showStorageProblem();
