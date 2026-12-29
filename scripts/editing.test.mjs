import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { Markdown } from '@tiptap/markdown';
import { history, undoDepth } from '@tiptap/pm/history';
import { formatDocument, currentListType, deleteEmptyListParent } from '../formatting.mjs';
import { createEditorInput } from '../input.mjs';

function documentAt(content, text) {
  const e = new Editor({
    element: null,
    extensions: [StarterKit, Markdown],
    content,
    contentType: 'markdown',
  });
  e.registerPlugin(history());
  let end;
  e.state.doc.descendants((n, p) => {
    if (n.text === text) end = p + n.nodeSize;
  });
  assert.ok(end);
  e.commands.setTextSelection(end);
  return e;
}
function type(e, text) {
  e.view.dispatch(e.state.tr.insertText(text));
}
function format(e, action) {
  assert.ok(formatDocument(e, action));
  e.state.doc.check();
}
test('続けて入力、見出し3回、追記をそれぞれ取り消せる', () => {
  const e = documentAt('書きかけ', '書きかけ');
  type(e, 'です');
  for (let i = 0; i < 3; i++) format(e, 'heading');
  type(e, '。');
  for (const markdown of [
    '### 書きかけです',
    '## 書きかけです',
    '# 書きかけです',
    '書きかけです',
    '書きかけ',
  ]) {
    assert.ok(e.commands.undo());
    assert.equal(e.getMarkdown(), markdown);
  }
});
const tree = '- 親\n  - 子\n    - 孫\n    - 隣\n  - 次の子\n- 次の親';
for (const target of ['親', '子', '孫', '隣', '次の子', '次の親']) {
  for (const action of ['bullet', 'heading', 'ordered', 'outdent']) {
    test(target + 'の' + action + 'を1回で元に戻す', () => {
      const e = documentAt(tree, target);
      type(e, '追加');
      const before = e.getJSON(),
        caret = e.state.selection.head;
      format(e, action);
      if (action === 'bullet' || action === 'heading') assert.equal(currentListType(e), null);
      if (action === 'heading') assert.equal(e.getAttributes('heading').level, 1);
      if (action === 'ordered') assert.equal(currentListType(e), 'orderedList');
      assert.equal(e.state.selection.$from.parent.textContent, target + '追加');
      assert.equal(undoDepth(e.state), 2);
      const after = e.getJSON();
      assert.ok(e.commands.undo());
      assert.deepEqual(e.getJSON(), before);
      assert.equal(e.state.selection.head, caret);
      assert.ok(e.commands.redo());
      assert.deepEqual(e.getJSON(), after);
    });
  }
}
test('複数選択した項目を一度に本文に戻し、範囲も含めて取り消せる', () => {
  const e = documentAt(tree, '隣');
  e.commands.setTextSelection({ from: e.state.selection.from - 6, to: e.state.selection.from });
  const before = e.getJSON(),
    selection = e.state.selection.toJSON();
  format(e, 'bullet');
  assert.equal(e.state.selection.$from.depth, 1);
  assert.equal(e.state.selection.$to.depth, 1);
  e.commands.undo();
  assert.deepEqual(e.getJSON(), before);
  assert.deepEqual(e.state.selection.toJSON(), selection);
});
test('分割されたリストをまたぐ字下げを取り消しても直前の文字が残る', () => {
  const e = documentAt('- 親\n  - 子\n\n* 対象\n* 次', '対象');
  type(e, '追加');
  const before = e.getJSON();
  format(e, 'indent');
  assert.equal(e.state.selection.$from.depth, 5);
  e.commands.undo();
  assert.deepEqual(e.getJSON(), before);
});
test('本文で左にスワイプしても引用やコードを解除しない', () => {
  for (const markdown of ['> 文章', '~~~\n文章\n~~~']) {
    const e = documentAt(markdown, '文章');
    const before = e.getJSON();
    assert.equal(formatDocument(e, 'outdent'), false);
    assert.deepEqual(e.getJSON(), before);
  }
});
test('太字の切り替えをまたぐ入力の区切りを保つ', () => {
  const e = documentAt('今日', '今日');
  type(e, 'の');
  format(e, 'bold');
  type(e, '予定');
  assert.equal(e.getMarkdown(), '今日の**予定**');
  e.commands.undo();
  assert.equal(e.getMarkdown(), '今日の');
});
test('リスト5種類で選択範囲を変えても、文字が残り、失敗時には元の書式が残る', () => {
  const samples = [
    tree,
    tree.replaceAll('- ', '1. '),
    tree.replaceAll('    -', '    1.'),
    tree.replace('  - 子', '  1. 子').replace('  - 次の子', '  2. 次の子'),
    tree.replace('- 次の親', '\n* 次の親'),
  ];
  for (const source of samples) {
    const e = documentAt(source, '親');
    const doc = e.state.doc,
      positions = [];
    doc.descendants((node, pos) => {
      if (node.isText) positions.push(pos);
    });
    assert.equal(positions.length, 6);
    for (const from of positions)
      for (const to of positions.filter((pos) => pos >= from)) {
        for (const action of ['bullet', 'heading', 'ordered', 'indent', 'outdent']) {
          e.commands.setTextSelection({ from, to });
          const description = source + ' ' + from + '–' + to + ' ' + action;
          const changed = formatDocument(e, action);
          e.state.doc.check();
          assert.equal(e.state.doc.textContent, doc.textContent, description);
          assert.equal(changed, !doc.eq(e.state.doc), description);
          if (changed) assert.ok(e.commands.undo(), description);
          assert.ok(doc.eq(e.state.doc), description);
          assert.equal(undoDepth(e.state), 0, description);
        }
      }
    e.destroy();
  }
});

const shopping = '- 1月\n  - 前の子\n- 対象\n  - **買うもの**\n    - 加湿器\n- 次';
function emptyParent(source = shopping) {
  const e = documentAt(source, '対象');
  const end = e.state.selection.head;
  e.view.dispatch(e.state.tr.delete(end - '対象'.length, end));
  return e;
}
function itemDepths(e) {
  const result = [];
  e.state.doc.descendants((node, pos) => {
    if (node.isText) result.push([node.text, e.state.doc.resolve(pos).depth]);
  });
  return result;
}
for (const [name, source] of [
  ['箇条書き', shopping],
  ['番号付き', shopping.replaceAll('- ', '1. ')],
  ['箇条書きと番号付きが混在するリスト', shopping.replace('- **買うもの**', '1. **買うもの**')],
  ['隣接する別リスト', shopping.replace('- 対象', '\n* 対象').replace('- 次', '* 次')],
]) {
  test(name + 'の空の親だけを消し、子孫の階層・書式・取り消しを保つ', () => {
    const e = emptyParent(source);
    const before = e.state.doc,
      depths = itemDepths(e),
      cursor = e.state.selection.head;
    assert.equal(deleteEmptyListParent(e.view), true);
    const after = e.state.doc;
    after.check();
    assert.ok(!before.eq(after));
    assert.deepEqual(itemDepths(e), depths);
    const { $cursor } = e.state.selection;
    assert.equal($cursor.parent.textContent, '買うもの');
    assert.equal($cursor.parentOffset, 0);
    assert.ok($cursor.parent.firstChild.marks.some((mark) => mark.type.name === 'bold'));
    assert.equal(undoDepth(e.state), 2);
    type(e, '追記');
    assert.ok(e.commands.undo());
    assert.ok(e.state.doc.eq(after));
    assert.ok(e.commands.undo());
    assert.ok(e.state.doc.eq(before));
    assert.equal(e.state.selection.head, cursor);
    assert.ok(e.commands.redo());
    assert.ok(e.state.doc.eq(after));
    e.destroy();
  });
}
test('先頭にある空の親では階層を維持して子に移る', () => {
  const e = emptyParent(shopping.slice(shopping.indexOf('- 対象')));
  const before = e.state.doc;
  assert.equal(deleteEmptyListParent(e.view), true);
  assert.ok(e.state.doc.eq(before));
  assert.equal(e.state.selection.$cursor.parent.textContent, '買うもの');
  assert.equal(e.state.selection.$cursor.parentOffset, 0);
  assert.equal(undoDepth(e.state), 1);
  e.destroy();
});
function inputFor(actions = []) {
  return createEditorInput({ runAction: (action) => actions.push(action), followCaret() {} });
}
test('通常の削除や変換中は空の親の削除を横取りしない', () => {
  const e = emptyParent();
  const { handleKeyDown, handleDOMEvents } = inputFor().editorProps;
  const before = e.state.doc;
  const deletion = { inputType: 'deleteContentBackward', cancelable: true };
  assert.equal(handleDOMEvents.beforeinput(e.view, { ...deletion, cancelable: false }), false);
  assert.equal(
    handleDOMEvents.beforeinput(e.view, { ...deletion, inputType: 'deleteContentForward' }),
    false,
  );
  assert.equal(handleDOMEvents.beforeinput(e.view, { ...deletion, isComposing: true }), false);
  handleDOMEvents.compositionstart(e.view);
  assert.equal(handleDOMEvents.beforeinput(e.view, deletion), false);
  assert.equal(handleKeyDown(e.view, { key: 'Backspace' }), false);
  assert.ok(e.state.doc.eq(before));
  e.commands.setTextSelection(4);
  assert.equal(deleteEmptyListParent(e.view), false);
  e.commands.setTextSelection({ from: 3, to: 4 });
  assert.equal(deleteEmptyListParent(e.view), false);
  e.destroy();
});
test('スマホの後退削除と物理Backspaceの文書・カーソルが一致する', () => {
  const a = emptyParent(),
    b = emptyParent();
  const { handleKeyDown, handleDOMEvents } = inputFor().editorProps;
  let prevented = 0;
  const preventDefault = () => {
    prevented++;
  };
  assert.equal(
    handleDOMEvents.beforeinput(a.view, {
      inputType: 'deleteContentBackward',
      cancelable: true,
      preventDefault,
    }),
    true,
  );
  assert.equal(handleKeyDown(b.view, { key: 'Backspace', preventDefault }), true);
  assert.equal(prevented, 2);
  assert.deepEqual(a.getJSON(), b.getJSON());
  assert.equal(a.state.selection.head, b.state.selection.head);
  a.destroy();
  b.destroy();
});
test('日本語変換中は最後の操作だけを保留し、ノート移動時には破棄する', async () => {
  const actions = [];
  const input = inputFor(actions);
  const { handleKeyDown, handleDOMEvents } = input.editorProps;
  const view = { composing: false },
    tab = { key: 'Tab', preventDefault() {} };
  for (const cancel of [false, true]) {
    handleDOMEvents.compositionstart(view);
    assert.equal(handleKeyDown(view, { ...tab, isComposing: true }), false);
    assert.equal(handleKeyDown(view, tab), true);
    assert.equal(handleKeyDown(view, { ...tab, shiftKey: true }), true);
    handleDOMEvents.compositionend(view);
    assert.deepEqual(actions, []);
    if (cancel) input.cancelPendingAction();
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.deepEqual(actions, cancel ? [] : ['outdent']);
    actions.length = 0;
  }
});
