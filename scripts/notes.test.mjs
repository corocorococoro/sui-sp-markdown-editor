import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getSchema } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { createNotebook } from '../notes.mjs';

const schema = getSchema([StarterKit]);
function content(text) {
  return { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] };
}
function note(id) {
  return { id, title: id, content: content(id) };
}
function saved(activeId = 'A') {
  return JSON.stringify({ notes: [note('A'), note('B')], activeId });
}
function fixture(raw = saved()) {
  const disk = { raw, writes: 0, full: false };
  const book = createNotebook({
    schema,
    intro: '最初のノート',
    read: () => disk.raw,
    write: (value) => {
      if (disk.full) throw new Error('QuotaExceededError');
      disk.raw = value;
      disk.writes++;
    },
  });
  return { disk, book };
}

test('古い形式の保存データを保持し、変更がなければ書き込まない', () => {
  const { book, disk } = fixture(saved('B'));
  assert.equal(book.current().id, 'B');
  assert.equal(book.save(), true);
  assert.equal(book.hasUnsavedNotes(), false);
  assert.equal(disk.writes, 0);
  assert.equal(disk.raw, saved('B'));
});
test('切り替え直前の編集と選択先をまとめて保存し、削除後も最後の1冊を残す', () => {
  const { book, disk } = fixture();
  const [a, b] = book.notes;
  a.content = content('直前の編集');
  book.select(b);
  book.save();
  book.save();
  assert.equal(disk.writes, 1);
  assert.deepEqual(JSON.parse(disk.raw), { notes: [a, b], activeId: 'B' });
  book.remove(b);
  book.save();
  assert.equal(book.current(), a);
  assert.equal(disk.writes, 2);
  assert.deepEqual(JSON.parse(disk.raw), { notes: [a], activeId: 'A' });
  book.remove(a);
  assert.equal(book.notes.length, 1);
});
test('新規作成後のノートと以前の編集を容量不足からの復帰時に保存する', () => {
  const { book, disk } = fixture();
  disk.full = true;
  book.current().content = content('未保存');
  assert.equal(book.save(), false);
  book.create('', content('追加'));
  const id = book.current().id;
  assert.equal(book.save(), false);
  assert.equal(book.hasUnsavedNotes(), true);
  assert.equal(disk.raw, saved());
  disk.full = false;
  assert.equal(book.save(), true);
  const reopened = fixture(disk.raw).book;
  assert.equal(reopened.current().id, id);
  assert.deepEqual(reopened.notes[1].content, content('未保存'));
  assert.deepEqual(reopened.current().content, content('追加'));
  assert.equal(disk.writes, 1);
});
test('別タブの選択変更は許可し、通知前の編集競合でも上書きしない', () => {
  const { book, disk } = fixture();
  disk.raw = saved('B');
  book.checkStorage(disk.raw);
  assert.equal(book.problem, null);
  book.current().content = content('こちらの編集');
  disk.raw = JSON.stringify({ notes: [note('別の編集')], activeId: '別の編集' });
  assert.equal(book.save(), false);
  assert.deepEqual(book.problem, { kind: 'conflict', raw: disk.raw });
  assert.equal(book.hasUnsavedNotes(), true);
  assert.deepEqual(book.snapshot().notes[0].content, content('こちらの編集'));
  assert.equal(disk.writes, 0);
});
test('保存前に別タブで削除された場合も復旧まで自動保存を止める', () => {
  const { book, disk } = fixture();
  disk.raw = null;
  book.checkStorage(disk.raw);
  assert.deepEqual(book.problem, { kind: 'conflict', raw: null });
  assert.equal(book.save(), false);
  assert.equal(book.hasUnsavedNotes(), false);
  assert.equal(disk.writes, 0);
});
test('JSON破損と不正な文書を上書きせず、読めるノートを復元する', () => {
  for (const raw of [
    '{',
    JSON.stringify({
      notes: [null, note('A'), note('A'), { ...note('B'), content: { type: 'unknown' } }],
      activeId: 'B',
    }),
  ]) {
    const { book, disk } = fixture(raw);
    assert.deepEqual(book.problem, { kind: 'corrupt', raw });
    assert.equal(book.notes.length, 1);
    if (raw !== '{') assert.equal(book.current().id, 'A');
    assert.equal(book.hasUnsavedNotes(), true);
    assert.equal(book.save(), false);
    assert.equal(disk.writes, 0);
  }
});
