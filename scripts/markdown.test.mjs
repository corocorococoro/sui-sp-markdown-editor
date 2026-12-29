import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { Markdown } from '@tiptap/markdown';
import { unsupportedMarkdown } from '../markdown.mjs';

test('読み込みで失われる書式は入れ子でも検出し、コード例は許可する', () => {
  const editor = new Editor({
    element: null,
    extensions: [StarterKit, Markdown],
    content: { type: 'doc', content: [{ type: 'paragraph' }] },
  });
  const parser = editor.markdown.instance;
  for (const source of [
    '> #### 大見出し',
    '- [x] 済み',
    '| A | B |\n|---|---|\n| 1 | 2 |',
    '<div>本文</div>',
    '- ![図](x.png)',
  ]) {
    assert.equal(unsupportedMarkdown(parser, source), true, source);
  }
  for (const source of [
    '### 本文\n\n- 親\n  - 子',
    '~~~\n#### 例\n~~~',
    '1. リンク [例](https://example.com)',
  ]) {
    assert.equal(unsupportedMarkdown(parser, source), false, source);
  }
  editor.destroy();
});
