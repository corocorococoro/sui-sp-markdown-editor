const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const root = path.resolve(__dirname, '../dist');
const mimes = {
  '.html': 'text/html',
  '.js': 'application/javascript',
  '.css': 'text/css',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};
const server = http.createServer((req, res) => {
  const name = path.resolve(
    root,
    '.' + decodeURIComponent(new URL(req.url, 'http://localhost').pathname),
  );
  if (name !== root && !name.startsWith(root + path.sep)) {
    res.writeHead(403);
    res.end();
    return;
  }
  const file = name === root ? path.join(root, 'index.html') : name;
  fs.readFile(file, (e, data) => {
    if (e) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.setHeader('Content-Type', mimes[path.extname(file)] || 'application/octet-stream');
    res.end(data);
  });
});
const sample = {
  id: 'saved',
  title: '大切な文章',
  content: {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text: '消えてはいけない文章' }] }],
  },
};
const docText = (n) => (n?.text || '') + (n?.content || []).map(docText).join('');
const results = [];
let browser, base;
async function check(name, fn) {
  const start = Date.now();
  try {
    await fn();
    results.push({ name, passed: true, ms: Date.now() - start });
    console.log('PASS', name);
  } catch (e) {
    results.push({ name, passed: false, error: e.message });
    console.error('FAIL', name, e.message);
  }
}
async function page(options = {}, raw) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    ...options,
  });
  const p = await context.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  if (raw !== undefined)
    await p.addInitScript((raw) => {
      if (sessionStorage.getItem('qa-seeded')) return;
      sessionStorage.setItem('qa-seeded', '1');
      localStorage.setItem('sui-notes-v1', raw);
    }, raw);
  await p.goto(base);
  await p.locator('.tiptap').waitFor();
  return { p, context, errors };
}
async function saved(p) {
  return p.evaluate(() => JSON.parse(localStorage.getItem('sui-notes-v1')));
}
async function create(p) {
  await p.locator('#toggle-notes').click();
  await p.locator('#new-note').click();
}
async function downloadText(p, button) {
  const pending = p.waitForEvent('download');
  await p.locator(button).click();
  const d = await pending;
  const stream = await d.createReadStream();
  let text = '';
  for await (const chunk of stream) text += chunk;
  return text;
}
async function viewport(p, height, offsetTop = 0) {
  await p.evaluate(
    ({ height, offsetTop }) => {
      if (!window.__qaViewport) {
        const v = new EventTarget();
        Object.assign(v, { height, width: innerWidth, offsetTop, offsetLeft: 0, scale: 1 });
        Object.defineProperty(window, 'visualViewport', { value: v, configurable: true });
        window.__qaViewport = v;
      } else Object.assign(window.__qaViewport, { height, offsetTop });
      dispatchEvent(new Event('resize'));
    },
    { height, offsetTop },
  );
  await p.waitForTimeout(70);
}
async function caret(p) {
  return p.evaluate(() => {
    const s = getSelection(),
      r = document.createRange();
    r.setStart(s.focusNode, s.focusOffset);
    r.collapse(true);
    const a = r.getBoundingClientRect(),
      t = document.querySelector('.toolbar').getBoundingClientRect();
    return { top: a.top, bottom: a.bottom, bar: t.top };
  });
}
(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + server.address().port;
  const executablePath =
    process.env.QA_BROWSER ||
    (fs.existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined);
  browser = await chromium.launch({ executablePath, headless: true, args: ['--no-sandbox'] });
  await check('同じノートで取り消しを保持し、別ノートから戻ると読んでいた位置を復元', async () => {
    const { p, context, errors } = await page();
    try {
      const selectLongNote = async () => {
        await p.locator('#toggle-notes').click();
        await p
          .locator('#notes .note-button')
          .filter({ hasText: '長文テスト' })
          .locator('button')
          .first()
          .click();
        await p.waitForTimeout(240);
      };
      const sheet = p.locator('.workspace');
      await p.evaluate(() => {
        const editor = document.querySelector('.tiptap').editor;
        editor.commands.setContent('長文テスト' + '\n\n読み返す文章'.repeat(120), {
          contentType: 'markdown',
        });
        editor.commands.setTextSelection(3);
      });
      await p.locator('[data-action=heading]').click();
      await p
        .locator('#notes .note-name')
        .filter({ hasText: '長文テスト' })
        .waitFor({ state: 'attached' });
      await selectLongNote();
      await p.locator('[data-action=undo]').click();
      assert.equal(await p.locator('.tiptap h1').count(), 0);
      const head = await p.evaluate(
        () => document.querySelector('.tiptap').editor.state.selection.head,
      );
      await p.locator('#toggle-notes').click();
      await sheet.evaluate((s) => {
        s.scrollTop = 820;
      });
      await p.locator('#new-note').click();
      await selectLongNote();
      assert.ok(Math.abs((await sheet.evaluate((s) => s.scrollTop)) - 820) < 2);
      assert.equal(
        await p.evaluate(() => document.querySelector('.tiptap').editor.state.selection.head),
        head,
      );
      assert.ok(await p.locator('[data-action=undo]').isDisabled());
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });
  await check('保存・高速切替・ノートごとの取り消し', async () => {
    const { p, context, errors } = await page();
    try {
      await create(p);
      await p.locator('.tiptap').fill('ノートA');
      await create(p);
      assert.equal(
        docText((await saved(p)).notes.find((n) => n.title === 'ノートA').content),
        'ノートA',
      );
      await p.locator('.tiptap').fill('ノートB');
      await p.locator('[data-action=undo]').click();
      assert.equal((await p.locator('.tiptap').innerText()).trim(), '');
      await p.keyboard.insertText('ノートB');
      await p.locator('#toggle-notes').click();
      await p
        .locator('#notes .note-button')
        .filter({ hasText: 'ノートA' })
        .locator('button')
        .first()
        .click();
      await p.waitForTimeout(40);
      assert.ok(await p.locator('[data-action=undo]').isDisabled());
      assert.equal(await p.locator('.tiptap').innerText(), 'ノートA');
      assert.equal(
        docText((await saved(p)).notes.find((n) => n.title === 'ノートB').content),
        'ノートB',
      );
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });
  await check('閉じる直前の入力・再読み込み・容量不足からの復帰', async () => {
    const { p, context, errors } = await page();
    try {
      await create(p);
      await p.evaluate(() => {
        document.querySelector('.tiptap').editor.commands.insertContent('直前の入力');
        dispatchEvent(new Event('pagehide'));
      });
      await p.reload();
      assert.match(await p.locator('.tiptap').innerText(), /直前の入力/);
      await p.evaluate(() => {
        window.__set = Storage.prototype.setItem;
        Storage.prototype.setItem = function () {
          throw new DOMException('full', 'QuotaExceededError');
        };
        document.querySelector('.tiptap').editor.commands.insertContent('保持する');
      });
      await p.waitForTimeout(430);
      assert.equal(await p.locator('#save-status').innerText(), '保存できません');
      assert.match(await p.locator('.tiptap').innerText(), /保持する/);
      await p.evaluate(() => {
        Storage.prototype.setItem = window.__set;
        document.querySelector('.tiptap').editor.commands.insertContent('復帰');
      });
      await p.waitForTimeout(430);
      assert.match(await p.locator('#save-status').innerText(), /保存済み/);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });
  for (const fixture of [
    { name: '壊れたJSON', raw: '{"notes":[' },
    {
      name: '一部のノートだけが不正',
      raw: JSON.stringify({ notes: [sample, null], activeId: 'saved' }),
      recover: true,
    },
    {
      name: '未知の文書形式',
      raw: JSON.stringify({
        notes: [{ ...sample, content: { type: 'unknown' } }],
        activeId: 'saved',
      }),
    },
  ])
    await check(fixture.name + 'を上書きしない', async () => {
      const { p, context, errors } = await page({}, fixture.raw);
      try {
        assert.ok(await p.locator('#storage-dialog').isVisible());
        assert.equal(await p.evaluate(() => localStorage.getItem('sui-notes-v1')), fixture.raw);
        if (fixture.recover)
          assert.equal(await p.locator('.tiptap').innerText(), '消えてはいけない文章');
        const original = await downloadText(p, '#download-stored');
        assert.equal(original, fixture.raw);
        await p.evaluate(() => dispatchEvent(new Event('pagehide')));
        assert.equal(await p.evaluate(() => localStorage.getItem('sui-notes-v1')), fixture.raw);
        assert.deepEqual(errors, []);
      } finally {
        await context.close();
      }
    });
  await check('複数タブの競合・退避・最新データの読み直し', async () => {
    const { p: a, context } = await page();
    try {
      const b = await context.newPage();
      await b.goto(base);
      await a.evaluate(() =>
        document.querySelector('.tiptap').editor.commands.insertContent('Aの編集'),
      );
      await a.waitForTimeout(430);
      await b.locator('#storage-dialog').waitFor({ state: 'visible' });
      await b.locator('#storage-dialog .dialog-close').click();
      await b.evaluate(() =>
        document.querySelector('.tiptap').editor.commands.insertContent('Bの未保存編集'),
      );
      await b.waitForTimeout(430);
      const disk = await a.evaluate(() => localStorage.getItem('sui-notes-v1'));
      assert.ok(disk.includes('Aの編集'));
      assert.ok(!disk.includes('Bの未保存編集'));
      await b.locator('#toggle-notes').click();
      await b.locator('#storage-help').click();
      const local = await downloadText(b, '#download-local');
      assert.ok(local.includes('Bの未保存編集'));
      b.once('dialog', (d) => d.accept());
      await b.locator('#reload-storage').click();
      await b.waitForLoadState('domcontentloaded');
      await b.locator('.tiptap').waitFor();
      assert.match(await b.locator('.tiptap').innerText(), /Aの編集/);
      assert.ok(!(await b.locator('#storage-dialog').isVisible()));
    } finally {
      await context.close();
    }
  });
  await check('別タブからの保存データ削除も検出する', async () => {
    const { p: a, context } = await page();
    try {
      const b = await context.newPage();
      await b.goto(base);
      await a.evaluate(() => localStorage.clear());
      await b.locator('#storage-dialog').waitFor({ state: 'visible' });
      assert.ok(await b.locator('#download-stored').isDisabled());
      await b.evaluate(() => dispatchEvent(new Event('pagehide')));
      assert.equal(await b.evaluate(() => localStorage.getItem('sui-notes-v1')), null);
    } finally {
      await context.close();
    }
  });
  await check('非対応Markdownの黙った欠落を防ぐ', async () => {
    const { p, context } = await page();
    try {
      const before = await p.evaluate(() => localStorage.getItem('sui-notes-v1'));
      for (const source of [
        '| 名前 | 値 |\n|---|---|\n|重要|123|',
        '![画像](https://example.invalid/image.png)',
        '<div>HTML</div>',
        '- [ ] 未完了',
        '#### H4',
      ]) {
        await p
          .locator('#file-input')
          .setInputFiles({
            name: 'test.md',
            mimeType: 'text/markdown',
            buffer: Buffer.from(source),
          });
        await p.locator('#unsupported-dialog').waitFor({ state: 'visible' });
        assert.equal(await p.evaluate(() => localStorage.getItem('sui-notes-v1')), before);
        await p.locator('#unsupported-dialog .dialog-close').click();
      }
    } finally {
      await context.close();
    }
  });
  await check('対応Markdownの読み込み・書き出し・番号継続', async () => {
    const { p, context, errors } = await page();
    try {
      const source =
        '# 題名\n\n**太字**と*斜体*と[リンク](https://example.com)\n\n> 引用\n\n1. 一番\n2. 二番\n\n```text\n| 表に見えるコード |\n![コード内の画像](url)\n```';
      await p
        .locator('#file-input')
        .setInputFiles({
          name: 'valid.md',
          mimeType: 'text/markdown',
          buffer: Buffer.from(source),
        });
      await p.waitForTimeout(100);
      assert.equal(await p.locator('.tiptap h1').innerText(), '題名');
      assert.equal(await p.locator('.tiptap strong').innerText(), '太字');
      assert.equal(await p.locator('.tiptap ol>li').count(), 2);
      await p.locator('#export').click();
      const out = await downloadText(p, '#download');
      for (const phrase of [
        '**太字**',
        '[リンク](https://example.com)',
        '1. 一番',
        '2. 二番',
        '![コード内の画像](url)',
      ])
        assert.ok(out.includes(phrase), phrase);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });
  await check('箇条書き・番号付き・深い階層の解除・見出し', async () => {
    const { p, context } = await page();
    try {
      await create(p);
      await p.locator('.tiptap').fill('一番');
      await p.locator('[data-action=ordered]').click();
      await p.keyboard.press('Enter');
      await p.keyboard.insertText('二番');
      await p.locator('[data-action=indent]').click();
      assert.equal(await p.locator('.tiptap ol ol').count(), 1);
      await p.locator('[data-action=bullet]').click();
      await p.waitForTimeout(40);
      assert.equal(await p.locator('[data-action=bullet]').getAttribute('aria-pressed'), 'true');
      assert.equal(await p.locator('[data-action=ordered]').getAttribute('aria-pressed'), 'false');
      await p.locator('[data-action=bullet]').click();
      assert.equal(
        await p
          .locator('.tiptap p')
          .filter({ hasText: '二番' })
          .evaluate((e) => e.closest('li')),
        null,
      );
      for (const tag of ['h1', 'h2', 'h3', 'p']) {
        await p.locator('[data-action=heading]').click();
        assert.equal(
          await p
            .locator('.tiptap>' + tag)
            .filter({ hasText: '二番' })
            .count(),
          1,
        );
      }
    } finally {
      await context.close();
    }
  });
  await check('短いタッチ操作・変換中の追従・遅い位置ずれ・読み返し', async () => {
    const { p, context, errors } = await page();
    try {
      await create(p);
      await p.locator('.tiptap').fill('日本語');
      const cdp = await context.newCDPSession(p);
      async function swipe(dx) {
        const r = await p.locator('.toolbar').boundingBox(),
          x = r.x + r.width * 0.6,
          y = r.y + 22;
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
        for (let i = 1; i <= 5; i++)
          await cdp.send('Input.dispatchTouchEvent', {
            type: 'touchMove',
            touchPoints: [{ x: x + (dx * i) / 5, y }],
          });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await p.waitForTimeout(40);
      }
      await swipe(28);
      assert.equal(await p.locator('.tiptap ul').count(), 1);
      await swipe(-28);
      assert.equal(await p.locator('.tiptap ul').count(), 0);
      await viewport(p, 300);
      await p.evaluate(() => {
        const e = document.querySelector('.tiptap').editor;
        e.commands.setContent({
          type: 'doc',
          content: Array.from({ length: 22 }, (_, i) => ({
            type: 'paragraph',
            content: [{ type: 'text', text: '文章 ' + i }],
          })),
        });
        e.commands.focus('end');
      });
      await p.waitForTimeout(100);
      for (const n of [40, 70]) {
        const text = 'はたはた'.repeat(n);
        await cdp.send('Input.imeSetComposition', {
          text,
          selectionStart: text.length,
          selectionEnd: text.length,
        });
        await p.waitForTimeout(150);
        const g = await caret(p);
        assert.ok(g.bottom + 22 <= g.bar, JSON.stringify(g));
      }
      const text = 'はたはた'.repeat(70);
      await cdp.send('Input.insertText', { text });
      await p.waitForTimeout(800);
      await p.locator('.workspace').evaluate((e) => e.scrollBy(0, -90));
      await p.waitForTimeout(250);
      let g = await caret(p);
      assert.ok(g.bottom + 22 <= g.bar);
      await p.locator('.workspace').evaluate((e) => {
        e.dispatchEvent(new Event('touchmove', { bubbles: true }));
        e.scrollTop -= 120;
      });
      const reading = await p.locator('.workspace').evaluate((e) => e.scrollTop);
      await p.waitForTimeout(300);
      assert.ok(
        Math.abs((await p.locator('.workspace').evaluate((e) => e.scrollTop)) - reading) < 2,
      );
      await p.keyboard.insertText('再開');
      await p.waitForTimeout(120);
      g = await caret(p);
      assert.ok(g.bottom + 22 <= g.bar);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });
  await check('縦横画面・キーボード・ダイアログの表示範囲', async () => {
    const { p, context } = await page();
    try {
      for (const size of [
        { width: 320, height: 740 },
        { width: 390, height: 844 },
        { width: 844, height: 390 },
      ]) {
        await p.setViewportSize(size);
        await viewport(p, Math.min(size.height, 300));
        const data = await p.evaluate(() => {
          const b = document.querySelector('.toolbar').getBoundingClientRect(),
            s = document.querySelector('.workspace').getBoundingClientRect();
          return {
            right: b.right,
            left: b.left,
            bottom: b.bottom,
            height: b.height,
            sheet: s.bottom,
            overflow: document.documentElement.scrollWidth > innerWidth,
            buttons: [...document.querySelectorAll('.toolbar button')].map(
              (e) => e.getBoundingClientRect().width,
            ),
          };
        });
        assert.ok(!data.overflow);
        assert.ok(data.left >= 0 && data.right <= size.width);
        assert.equal(data.height, 44);
        assert.ok(data.bottom <= 300);
        assert.ok(data.sheet < data.bottom - data.height);
        assert.ok(data.buttons.every((n) => n >= 44));
      }
      await p.evaluate(() => document.querySelector('#help-dialog').showModal());
      const dialog = await p.locator('#help-dialog').boundingBox();
      assert.ok(dialog.y >= 0 && dialog.y + dialog.height <= 300, JSON.stringify(dialog));
    } finally {
      await context.close();
    }
  });
  await check('表示倍率・リセット・再起動・書式と選択とIMEの保持', async () => {
    const { p, context, errors } = await page();
    try {
      await p.evaluate(() =>
        document
          .querySelector('.tiptap')
          .editor.commands.setContent('# 見出し\n\n本文です。\n\n- 箇条書き\n  - 下の階層', {
            contentType: 'markdown',
          }),
      );
      const markdown = await p.evaluate(() =>
        document.querySelector('.tiptap').editor.getMarkdown(),
      );
      await p.locator('#toggle-notes').click();
      await p.locator('#zoom-out').click();
      assert.equal(await p.locator('#zoom-reset').innerText(), '90%');
      await p.locator('#zoom-reset').click();
      assert.equal(await p.locator('#zoom-reset').innerText(), '100%');
      for (let i = 0; i < 5; i++) await p.locator('#zoom-in').click();
      assert.equal(await p.locator('#zoom-reset').innerText(), '200%');
      assert.ok(await p.locator('#zoom-in').isDisabled());
      assert.equal(
        await p.locator('.tiptap').evaluate((e) => getComputedStyle(e).fontSize),
        '32px',
      );
      assert.equal(
        await p.locator('.tiptap h1').evaluate((e) => getComputedStyle(e).fontSize),
        '54px',
      );
      assert.equal(
        await p.locator('.toolbar').evaluate((e) => e.getBoundingClientRect().height),
        44,
      );
      assert.equal(
        await p.evaluate(() => document.querySelector('.tiptap').editor.getMarkdown()),
        markdown,
      );
      await p.reload();
      await p.locator('.tiptap').waitFor();
      assert.equal(await p.locator('#zoom-reset').innerText(), '200%');
      await p.locator('#toggle-notes').click();
      for (let i = 0; i < 8; i++) await p.locator('#zoom-out').click();
      assert.equal(await p.locator('#zoom-reset').innerText(), '75%');
      assert.ok(await p.locator('#zoom-out').isDisabled());
      await p.locator('#zoom-reset').click();
      const cdp = await context.newCDPSession(p);
      await p.evaluate(() => {
        const e = document.querySelector('.tiptap').editor;
        e.commands.focus('end');
        window.__zoomCompositionEnds = 0;
        e.view.dom.addEventListener('compositionend', () => window.__zoomCompositionEnds++);
      });
      await p.waitForFunction(() => document.activeElement === document.querySelector('.tiptap'));
      const text = 'にほんごへんかんちゅう';
      await cdp.send('Input.imeSetComposition', {
        text,
        selectionStart: text.length,
        selectionEnd: text.length,
      });
      const before = await p.evaluate(() => {
        const e = document.querySelector('.tiptap').editor;
        return {
          selection: e.state.selection.toJSON(),
          composing: e.view.composing,
          text: getSelection().focusNode.textContent,
        };
      });
      assert.ok(before.composing);
      await p.locator('#zoom-in').click();
      const after = await p.evaluate(() => {
        const e = document.querySelector('.tiptap').editor;
        return {
          selection: e.state.selection.toJSON(),
          composing: e.view.composing,
          text: getSelection().focusNode.textContent,
          ends: window.__zoomCompositionEnds,
          focused: e.isFocused,
        };
      });
      assert.equal(after.ends, 0);
      assert.ok(after.composing);
      assert.ok(after.focused);
      assert.deepEqual(after.selection, before.selection);
      assert.equal(after.text, before.text);
      await cdp.send('Input.insertText', { text });
      await p.waitForTimeout(400);
      await p.evaluate(() => document.querySelector('#scrim').click());
      await viewport(p, 300);
      await p.waitForTimeout(300);
      const g = await caret(p);
      assert.ok(g.bottom + 22 <= g.bar, JSON.stringify(g));
      assert.match(await p.locator('.tiptap').innerText(), /にほんごへんかんちゅう/);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });
  await check('最大最小倍率の折り返し・縦横画面・設定破損時の復帰', async () => {
    const { p, context } = await page();
    try {
      await p.locator('#toggle-notes').click();
      for (const size of [
        { width: 320, height: 740 },
        { width: 390, height: 844 },
        { width: 844, height: 390 },
        { width: 1280, height: 900 },
      ]) {
        await p.setViewportSize(size);
        for (const target of [75, 200]) {
          await p.locator('#zoom-reset').click();
          for (let i = 0; i < (target === 75 ? 3 : 5); i++)
            await p.locator(target === 75 ? '#zoom-out' : '#zoom-in').click();
          const result = await p.evaluate(() => {
            const e = document.querySelector('.tiptap'),
              r = e.getBoundingClientRect();
            return {
              font: parseFloat(getComputedStyle(e).fontSize),
              h1: parseFloat(getComputedStyle(e.querySelector('h1')).fontSize),
              horizontal: e.scrollWidth > r.width + 1,
              page: document.documentElement.scrollWidth > innerWidth,
            };
          });
          assert.equal(result.font, (16 * target) / 100);
          assert.equal(
            result.h1,
            ((size.width <= 700 || size.height <= 500 ? 27 : 32) * target) / 100,
          );
          assert.ok(!result.horizontal, JSON.stringify(result));
          assert.ok(!result.page, JSON.stringify(result));
        }
      }
      for (const invalid of ['oops', '999', '0', 'null']) {
        await p.evaluate((value) => localStorage.setItem('sui-display-zoom-v1', value), invalid);
        await p.reload();
        await p.locator('.tiptap').waitFor();
        assert.equal(await p.locator('#zoom-reset').innerText(), '100%');
      }
    } finally {
      await context.close();
    }
  });
  await check('文字だけのサイズ変更・iOS自動ページ拡大を抑える設定', async () => {
    for (const device of [
      {
        name: 'iPhone',
        ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1',
        ios: true,
      },
      {
        name: 'iPad desktop mode',
        ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15',
        platform: 'MacIntel',
        touch: 5,
        ios: true,
      },
      {
        name: 'Android',
        ua: 'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/130.0.0.0 Mobile Safari/537.36',
        ios: false,
      },
      {
        name: 'Mac',
        ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15',
        platform: 'MacIntel',
        touch: 0,
        ios: false,
      },
    ]) {
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        userAgent: device.ua,
      });
      try {
        if (device.platform)
          await context.addInitScript(({ platform, touch }) => {
            Object.defineProperty(navigator, 'platform', { get: () => platform });
            Object.defineProperty(navigator, 'maxTouchPoints', { get: () => touch });
          }, device);
        const p = await context.newPage();
        await p.goto(base);
        await p.locator('.tiptap').waitFor();
        const meta = await p.locator('meta[name=viewport]').getAttribute('content');
        assert.equal(meta.includes('maximum-scale=1'), device.ios, device.name);
        assert.ok(!meta.includes('user-scalable=no'));
        await p.locator('#toggle-notes').click();
        async function geometry() {
          return p.evaluate(() => ({
            main: document.querySelector('main').getBoundingClientRect().width,
            sheet: document.querySelector('.workspace').getBoundingClientRect().width,
            bar: document.querySelector('.toolbar').getBoundingClientRect().toJSON(),
            button: document.querySelector('.toolbar button').getBoundingClientRect().width,
            menu: document.querySelector('#sidebar').getBoundingClientRect().width,
            scale: visualViewport.scale,
            font: getComputedStyle(document.querySelector('.tiptap')).fontSize,
          }));
        }
        const before = await geometry();
        assert.equal(before.font, '16px');
        for (let i = 0; i < 3; i++) await p.locator('#zoom-out').click();
        const small = await geometry();
        assert.equal(small.font, '12px');
        delete small.font;
        const baseline = { ...before };
        delete baseline.font;
        assert.deepEqual(small, baseline, device.name);
        await p.evaluate(() => document.querySelector('#scrim').click());
        await p.locator('.tiptap').click();
        await p.waitForTimeout(100);
        assert.equal(await p.evaluate(() => visualViewport.scale), 1, device.name);
        await p.locator('#toggle-notes').click();
        await p.locator('#zoom-reset').click();
        for (let i = 0; i < 5; i++) await p.locator('#zoom-in').click();
        const big = await geometry();
        assert.equal(big.font, '32px');
        delete big.font;
        assert.deepEqual(big, baseline, device.name);
      } finally {
        await context.close();
      }
    }
  });
  await check('常時表示の縦スクロール位置・先頭中間末尾・入力中の表示範囲', async () => {
    const { p, context, errors } = await page();
    try {
      await p.evaluate(() =>
        document
          .querySelector('.tiptap')
          .editor.commands.setContent({
            type: 'doc',
            content: Array.from({ length: 100 }, (_, i) => ({
              type: 'paragraph',
              content: [{ type: 'text', text: '長い文章の位置を確認する ' + i }],
            })),
          }),
      );
      async function metrics() {
        return p.evaluate(() => {
          const track = document.querySelector('#scroll-position'),
            thumb = track.firstElementChild,
            t = track.getBoundingClientRect(),
            h = thumb.getBoundingClientRect(),
            bar = document.querySelector('.toolbar').getBoundingClientRect(),
            sheet = document.querySelector('.workspace').getBoundingClientRect();
          return {
            hidden: track.hidden,
            top: t.top,
            bottom: t.bottom,
            left: t.left,
            right: t.right,
            height: t.height,
            thumbTop: h.top,
            thumbBottom: h.bottom,
            thumbHeight: h.height,
            bar: bar.top,
            sheetTop: sheet.top,
            sheetBottom: sheet.bottom,
            position: getComputedStyle(track).position,
            pointer: getComputedStyle(track).pointerEvents,
          };
        });
      }
      for (const visible of [
        { height: 844, offset: 0 },
        { height: 300, offset: 36 },
      ]) {
        await viewport(p, visible.height, visible.offset);
        for (const fraction of [0, 0.5, 1]) {
          await p
            .locator('.workspace')
            .evaluate((e, f) => (e.scrollTop = (e.scrollHeight - e.clientHeight) * f), fraction);
          await p.waitForTimeout(90);
          const g = await metrics();
          assert.ok(!g.hidden);
          assert.equal(g.position, 'fixed');
          assert.equal(g.pointer, 'none');
          assert.ok(g.top >= g.sheetTop && g.top >= visible.offset);
          assert.ok(g.bottom <= g.bar && g.bottom <= g.sheetBottom);
          assert.ok(g.left >= 0 && g.right <= 390);
          assert.ok(g.thumbHeight >= 28 && g.thumbHeight <= g.height);
          assert.ok(
            Math.abs(g.thumbTop - (g.top + fraction * (g.height - g.thumbHeight))) < 1,
            JSON.stringify(g),
          );
        }
      }
      const paused = await metrics();
      await p.waitForTimeout(1300);
      assert.deepEqual(await metrics(), paused);
      const e = await p.evaluate(() => document.querySelector('.tiptap').editor.getMarkdown());
      assert.ok(e.includes('位置を確認する 99'));
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });
  await check('縦スクロール位置の縦横・文字サイズ・PC・短い文書への追従', async () => {
    const { p, context } = await page();
    try {
      await p.evaluate(() =>
        document
          .querySelector('.tiptap')
          .editor.commands.setContent({
            type: 'doc',
            content: Array.from({ length: 80 }, (_, i) => ({
              type: 'paragraph',
              content: [{ type: 'text', text: '文章 '.repeat(12) + i }],
            })),
          }),
      );
      for (const size of [
        { width: 320, height: 740 },
        { width: 844, height: 390 },
        { width: 1280, height: 900 },
      ]) {
        await p.setViewportSize(size);
        await viewport(p, size.height);
        for (const zoom of ['75', '200']) {
          await p.evaluate((value) => {
            document.querySelector('#zoom-reset').click();
            for (let i = 0; i < (value === '75' ? 3 : 5); i++)
              document.querySelector(value === '75' ? '#zoom-out' : '#zoom-in').click();
          }, zoom);
          await p.waitForTimeout(100);
          const g = await p
            .locator('#scroll-position')
            .evaluate((e) => ({
              hidden: e.hidden,
              r: e.getBoundingClientRect().toJSON(),
              h: e.firstElementChild.getBoundingClientRect().toJSON(),
            }));
          assert.ok(!g.hidden);
          assert.ok(g.r.left >= 0 && g.r.right <= size.width);
          assert.ok(g.r.top >= 0 && g.r.bottom <= size.height);
          assert.ok(g.h.top >= g.r.top - 1 && g.h.bottom <= g.r.bottom + 1);
        }
      }
      await p.evaluate(() => {
        document.querySelector('#zoom-reset').click();
        document.querySelector('.tiptap').editor.commands.setContent('');
        scrollTo(0, 0);
      });
      await p.waitForTimeout(120);
      assert.ok(await p.locator('#scroll-position').evaluate((e) => e.hidden));
    } finally {
      await context.close();
    }
  });
  await check('字下げで行の高さを変えず、親・子・次の親の間隔を揃える', async () => {
    const { p, context, errors } = await page();
    try {
      for (const zoom of [75, 100, 200]) {
        await p.evaluate((value) => localStorage.setItem('sui-display-zoom-v1', value), String(zoom));
        await p.reload();
        await p.locator('.tiptap').waitFor();
        for (const tag of ['ul', 'ol']) {
          const metrics = await p.evaluate((tag) => {
            const root = document.querySelector('.tiptap');
            const editor = root.editor;
            const rows = () => Array.from(root.querySelectorAll('li > p'), (p) => {
              const { top, bottom, left } = p.getBoundingClientRect();
              return { top, bottom, left };
            });
            editor.commands.setContent(
              `<p>本文</p><${tag}><li>親</li><li>子</li><li>次</li></${tag}>`,
            );
            const before = rows();
            editor.state.doc.descendants((node, pos) => {
              if (node.text === '子') editor.commands.setTextSelection(pos + 1);
            });
            document.querySelector('[data-action=indent]').click();
            const after = rows();
            editor.commands.splitListItem('listItem');
            editor.commands.insertContent('孫');
            document.querySelector('[data-action=indent]').click();
            return {
              before, after, nested: rows(),
              margin: parseFloat(getComputedStyle(root.querySelector(tag)).marginTop),
            };
          }, tag);
          const { before, after, nested, margin } = metrics;
          assert.ok(Math.abs(margin - (12.8 * zoom) / 100) < 0.1);
          assert.ok(after[1].left > before[1].left);
          assert.deepEqual(after.map((r) => r.top), before.map((r) => r.top));
          assert.equal(nested.length, 4);
          assert.ok(nested[2].left > nested[1].left);
          for (let i = 1; i < nested.length; i++) {
            assert.ok(Math.abs(nested[i].top - nested[i - 1].bottom) < 0.5, JSON.stringify(metrics));
          }
        }
      }
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });
  await check('本文とリストの前後・見出し・引用・コードの余白', async () => {
    const { p, context } = await page();
    try {
      for (const zoom of [75, 100, 200]) {
        const result = await p.evaluate((scale) => {
          document.documentElement.style.setProperty('--text-scale', scale);
          const root = document.querySelector('.tiptap');
          const lines = '<p>前</p><ul><li>項目</li></ul><ol><li>番号</li></ol><p>後</p>';
          root.editor.commands.setContent(
            '<h1>題</h1>' +
              lines +
              '<p>続き</p><h1>章</h1><ul><li>項目</li></ul>' +
              '<h1>次</h1><blockquote>' +
              lines +
              '</blockquote><pre><code>aaa\nbbb</code></pre>',
          );
          function gaps(parent) {
            const boxes = Array.from(parent.children, (el) => el.getBoundingClientRect());
            return boxes.map(
              (box, i) => box.top - (i ? boxes[i - 1].bottom : parent.getBoundingClientRect().top),
            );
          }
          return {
            main: gaps(root),
            quote: gaps(root.querySelector('blockquote')),
            codeInset: getComputedStyle(root.querySelector('pre code')).paddingLeft,
          };
        }, zoom / 100);
        const { main, quote } = result;
        assert.equal(main[0], 0);
        assert.equal(quote[0], 0);
        assert.equal(main[3], 0);
        assert.equal(quote[2], 0);
        for (const gap of [main[2], main[4], main[5], quote[1], quote[3]]) {
          assert.ok(Math.abs(gap - (12.8 * zoom) / 100) < 0.1, JSON.stringify(result));
        }
        assert.equal(main[6], main[8]);
        assert.equal(main[1], main[7]);
        assert.equal(result.codeInset, '0px');
      }
    } finally {
      await context.close();
    }
  });
  await check('キーボード開閉で書式ボタンが横に動かず、横画面でも一覧が見える', async () => {
    const { p, context } = await page();
    try {
      const centers = () =>
        p.locator('.toolbar button').evaluateAll((buttons) =>
          buttons.map((b) => {
            const box = b.getBoundingClientRect();
            return box.x + box.width / 2;
          }),
        );
      for (const width of [320, 360, 390, 430]) {
        await p.setViewportSize({ width, height: 844 });
        await viewport(p, 844);
        const closed = await centers();
        await viewport(p, 340);
        assert.deepEqual(await centers(), closed);
      }
      await p.setViewportSize({ width: 844, height: 390 });
      await viewport(p, 390);
      await p.locator('#toggle-notes').click();
      await p.locator('#notes .note-button').first().waitFor();
      assert.ok((await p.locator('#notes').boundingBox()).height >= 52);
      const help = await p.locator('#help-side').boundingBox();
      assert.ok(help.y + help.height <= 390);
    } finally {
      await context.close();
    }
  });
  await check('分割された箇条書きの境目・子項目・取り消し・保存', async () => {
    const { p, context, errors } = await page();
    try {
      const source =
        '- 案件機能\n  - データ提出期限管理\n  - リマインドメール送信\n  - 給与計算引渡しフォルダ生成\n\n* **フォーマット自動生成**\n  * 付随する作業\n* freee取り込みcsvマージ\n* 給与計算実行フォルダ生成';
      await p
        .locator('#file-input')
        .setInputFiles({
          name: 'lists.md',
          mimeType: 'text/markdown',
          buffer: Buffer.from(source),
        });
      await p.waitForTimeout(80);
      assert.equal(await p.locator('.tiptap>ul').count(), 2);
      await p.evaluate(() => {
        const e = document.querySelector('.tiptap').editor;
        let target;
        e.state.doc.descendants((n, pos) => {
          if (n.isText && n.text === 'フォーマット自動生成') target = pos + 3;
        });
        e.commands.setTextSelection(target);
      });
      const before = await p.evaluate(() => document.querySelector('.tiptap').editor.getJSON());
      await p.locator('[data-action=indent]').click();
      await p.waitForTimeout(80);
      const item = p.locator('.tiptap p').filter({ hasText: 'フォーマット自動生成' });
      assert.equal(
        await item.evaluate((e) => {
          let count = 0;
          for (let n = e.parentElement; n; n = n.parentElement) if (n.matches('ul,ol')) count++;
          return count;
        }),
        2,
      );
      assert.equal(
        await item.evaluate(
          (e) => e.closest('li').parentElement.closest('li').firstElementChild.textContent,
        ),
        '案件機能',
      );
      assert.equal(await p.locator('.tiptap strong').innerText(), 'フォーマット自動生成');
      assert.equal(await p.locator('.tiptap>ul').last().locator(':scope>li').count(), 2);
      const selected = await p.evaluate(() => {
        const e = document.querySelector('.tiptap').editor;
        return {
          text: e.state.selection.$from.parent.textContent,
          offset: e.state.selection.$from.parentOffset,
        };
      });
      assert.deepEqual(selected, { text: 'フォーマット自動生成', offset: 3 });
      await p.locator('[data-action=undo]').click();
      assert.deepEqual(
        await p.evaluate(() => document.querySelector('.tiptap').editor.getJSON()),
        before,
      );
      await p.locator('[data-action=indent]').click();
      await p.waitForTimeout(450);
      await p.reload();
      await p.locator('.tiptap').waitFor();
      assert.equal(
        await p.locator('.tiptap>ul').first().locator('ul').first().locator(':scope>li').count(),
        4,
      );
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });
  await check('番号・混在・深い階層・複数項目の境目を越える字下げ', async () => {
    const { p, context, errors } = await page();
    try {
      for (const fixture of [
        { html: '<ul><li>親</li></ul><ul><li>対象</li><li>次</li></ul>', depth: 2 },
        {
          html: '<ol start="7"><li>親</li></ol><ol start="20"><li>対象</li><li>次</li></ol>',
          depth: 2,
          remaining: 21,
        },
        { html: '<ol><li>親</li></ol><ul><li>対象</li><li>次</li></ul>', depth: 2 },
        {
          html: '<ul><li>親<ul><li>既存の子</li></ul></li></ul><ol start="20"><li>対象</li><li>次</li></ol>',
          depth: 2,
          remaining: 21,
        },
        {
          html: '<ul><li>外側<ul><li>親</li></ul><ul><li>対象</li><li>次</li></ul></li></ul>',
          depth: 3,
        },
        {
          html: '<ul><li>親</li></ul><ul><li>対象</li><li>選択の最後</li><li>次</li></ul>',
          depth: 2,
          multi: true,
        },
        {
          html: '<ul><li>親</li></ul><ul><li>対象</li><li>選択の最後</li></ul>',
          depth: 2,
          multi: true,
        },
      ]) {
        const before = await p.evaluate(({ html, multi }) => {
          const e = document.querySelector('.tiptap').editor;
          e.commands.setContent(html);
          let start, end;
          e.state.doc.descendants((n, pos) => {
            if (n.isText && n.text === '対象') start = pos;
            if (n.isText && n.text === '選択の最後') end = pos + n.nodeSize;
          });
          e.commands.setTextSelection(multi ? { from: start, to: end } : start + 1);
          return e.state.doc.textContent;
        }, fixture);
        await p.locator('[data-action=indent]').click();
        await p.waitForTimeout(50);
        assert.equal(
          await p
            .locator('.tiptap p')
            .filter({ hasText: /^対象$/ })
            .evaluate((e) => {
              let count = 0;
              for (let n = e.parentElement; n; n = n.parentElement) if (n.matches('ul,ol')) count++;
              return count;
            }),
          fixture.depth,
          fixture.html,
        );
        assert.equal(
          await p.evaluate(() => {
            const e = document.querySelector('.tiptap').editor;
            e.state.doc.check();
            return e.state.doc.textContent;
          }),
          before,
        );
        if (fixture.remaining)
          assert.equal(
            await p.locator('.tiptap>ol').last().getAttribute('start'),
            String(fixture.remaining),
          );
        if (fixture.multi)
          assert.equal(
            await p
              .locator('.tiptap p')
              .filter({ hasText: '選択の最後' })
              .evaluate(
                (e) => e.closest('li').parentElement.closest('li').firstElementChild.textContent,
              ),
            '親',
          );
      }
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });
  await check('字下げ・戻す・解除・Tab・本当の先頭項目の扱い', async () => {
    const { p, context, errors } = await page();
    try {
      await p.evaluate(() => {
        const e = document.querySelector('.tiptap').editor;
        e.commands.setContent('<ul><li>親</li></ul><ul><li>対象</li><li>次</li></ul>');
        let pos;
        e.state.doc.descendants((n, p) => {
          if (n.isText && n.text === '対象') pos = p + 1;
        });
        e.commands.setTextSelection(pos);
        e.commands.focus();
      });
      await p.waitForFunction(() => document.activeElement === document.querySelector('.tiptap'));
      await p.keyboard.press('Tab');
      await p.waitForTimeout(50);
      assert.equal(
        await p
          .locator('.tiptap p')
          .filter({ hasText: /^対象$/ })
          .evaluate(
            (e) => e.closest('li').parentElement.closest('li').firstElementChild.textContent,
          ),
        '親',
      );
      await p.keyboard.press('Shift+Tab');
      assert.equal(
        await p
          .locator('.tiptap p')
          .filter({ hasText: /^対象$/ })
          .evaluate((e) =>
            e.closest('li').parentElement.parentElement.classList.contains('tiptap'),
          ),
        true,
      );
      await p.locator('[data-action=bullet]').click();
      assert.equal(
        await p
          .locator('.tiptap p')
          .filter({ hasText: /^対象$/ })
          .evaluate((e) => e.closest('li')),
        null,
      );
      await p.evaluate(() => {
        const e = document.querySelector('.tiptap').editor;
        e.commands.setContent('<ul><li>本当の先頭</li><li>後ろ</li></ul>');
        e.commands.setTextSelection(4);
      });
      const before = await p.evaluate(() => document.querySelector('.tiptap').editor.getJSON());
      await p.locator('[data-action=indent]').click();
      assert.deepEqual(
        await p.evaluate(() => document.querySelector('.tiptap').editor.getJSON()),
        before,
      );
      assert.match(await p.locator('#toast').innerText(), /先頭項目/);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });
  await check('バー操作直前のDOMカーソル位置とエディタ位置のずれ', async () => {
    const { p, context, errors } = await page();
    try {
      await p.evaluate(() => {
        const e = document.querySelector('.tiptap').editor;
        e.commands.setContent('<ul><li>親</li></ul><ul><li>対象</li><li>別の項目</li></ul>');
        e.commands.focus('end');
      });
      await p.waitForFunction(() => document.activeElement === document.querySelector('.tiptap'));
      await p.evaluate(() => {
        const target = [...document.querySelectorAll('.tiptap p')].find(
          (e) => e.textContent === '対象',
        ).firstChild;
        const range = document.createRange();
        range.setStart(target, 1);
        range.collapse(true);
        const selection = getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        const button = document.querySelector('[data-action=indent]');
        button.dispatchEvent(
          new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 1 }),
        );
        button.dispatchEvent(
          new PointerEvent('pointerup', { bubbles: true, button: 0, pointerId: 1 }),
        );
        button.click();
      });
      assert.equal(
        await p
          .locator('.tiptap p')
          .filter({ hasText: /^対象$/ })
          .evaluate(
            (e) => e.closest('li').parentElement.closest('li').firstElementChild.textContent,
          ),
        '親',
      );
      assert.equal(
        await p
          .locator('.tiptap p')
          .filter({ hasText: '別の項目' })
          .evaluate((e) =>
            e.closest('li').parentElement.parentElement.classList.contains('tiptap'),
          ),
        true,
      );
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });
  await check('空の親項目だけの削除・下の全階層の保持・取り消し・保存', async () => {
    const { p, context, errors } = await page();
    try {
      await p.evaluate(() => {
        const e = document.querySelector('.tiptap').editor;
        e.commands.setContent(
          '<ul><li><p>1月</p><ul><li><p></p></li><li><p>レンタル</p><ul><li><p>ベビーベッド</p></li><li><p>ハイローチェア</p></li></ul></li></ul></li><li><p></p><ul><li><p><strong>買うもの</strong></p><ul><li><p>ベビーカー</p></li><li><p>哺乳瓶除菌</p></li><li><p>加湿器</p></li><li><p>デロンギ</p></li><li><p>授乳クッション</p><ul><li><p>おやすみたまご</p></li></ul></li></ul></li></ul></li><li><p>次の項目</p></li></ul>',
        );
        e.view.updateState(
          e.state.constructor.create({
            schema: e.schema,
            doc: e.state.doc,
            plugins: e.state.plugins,
          }),
        );
        let target;
        e.state.doc.descendants((n, pos) => {
          if (n.type.name === 'listItem' && !n.firstChild.content.size && n.childCount > 1)
            target = pos + 2;
        });
        e.commands.setTextSelection(target);
        e.commands.focus();
      });
      await p.waitForFunction(() => document.activeElement === document.querySelector('.tiptap'));
      async function snapshot() {
        return p.evaluate(() => {
          const e = document.querySelector('.tiptap').editor;
          e.state.doc.check();
          return {
            doc: e.getJSON(),
            depths: [...document.querySelectorAll('.tiptap p')]
              .filter((p) => p.textContent)
              .map((p) => {
                let depth = 0;
                for (let n = p; n; n = n.parentElement) if (n.matches('ul,ol')) depth++;
                return [p.textContent, depth];
              }),
            html: e.getHTML(),
          };
        });
      }
      const before = await snapshot();
      await p.keyboard.press('Backspace');
      const after = await snapshot();
      assert.deepEqual(after.depths, before.depths);
      assert.equal(await p.locator('.tiptap>ul>li').count(), 2);
      assert.equal(await p.locator('.tiptap strong').innerText(), '買うもの');
      assert.deepEqual(
        await p.evaluate(() => {
          const c = document.querySelector('.tiptap').editor.state.selection.$from;
          return { text: c.parent.textContent, offset: c.parentOffset };
        }),
        { text: '買うもの', offset: 0 },
      );
      await p.locator('[data-action=undo]').click();
      assert.deepEqual((await snapshot()).doc, before.doc);
      await p.evaluate(() => document.querySelector('.tiptap').editor.commands.redo());
      assert.deepEqual((await snapshot()).doc, after.doc);
      await p.evaluate(() => dispatchEvent(new Event('pagehide')));
      await p.reload();
      await p.locator('.tiptap').waitFor();
      assert.deepEqual((await snapshot()).doc, after.doc);
      const markdown = await p.evaluate(() =>
        document.querySelector('.tiptap').editor.getMarkdown(),
      );
      await p
        .locator('#file-input')
        .setInputFiles({
          name: 'roundtrip.md',
          mimeType: 'text/markdown',
          buffer: Buffer.from(markdown),
        });
      await p.waitForTimeout(100);
      assert.deepEqual((await snapshot()).depths, before.depths);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });
  await check('ソフトキーボードのbeforeinput削除・変換中の保護', async () => {
    const { p, context, errors } = await page();
    try {
      const html =
        '<ul><li>前の項目<ul><li>既存の子</li></ul></li><li><p></p><ul><li>買うもの<ul><li>子</li></ul></li></ul></li></ul>';
      async function setup() {
        await p.evaluate((html) => {
          const e = document.querySelector('.tiptap').editor;
          e.commands.setContent(html);
          let target;
          e.state.doc.descendants((n, pos) => {
            if (n.type.name === 'listItem' && !n.firstChild.content.size && n.childCount > 1)
              target = pos + 2;
          });
          e.commands.setTextSelection(target);
          e.commands.focus();
        }, html);
        await p.waitForFunction(() => document.activeElement === document.querySelector('.tiptap'));
        await p.waitForTimeout(40);
      }
      await setup();
      const before = await p.evaluate(() => document.querySelector('.tiptap').editor.getJSON());
      const prevented = await p.evaluate(() => {
        const event = new InputEvent('beforeinput', {
          bubbles: true,
          cancelable: true,
          inputType: 'deleteContentBackward',
          isComposing: true,
        });
        document.querySelector('.tiptap').dispatchEvent(event);
        return event.defaultPrevented;
      });
      assert.equal(prevented, false);
      assert.deepEqual(
        await p.evaluate(() => document.querySelector('.tiptap').editor.getJSON()),
        before,
      );
      assert.equal(
        await p.evaluate(() => {
          const event = new InputEvent('beforeinput', {
            bubbles: true,
            cancelable: true,
            inputType: 'deleteContentBackward',
          });
          document.querySelector('.tiptap').dispatchEvent(event);
          return event.defaultPrevented;
        }),
        true,
      );
      assert.equal(
        await p
          .locator('.tiptap p')
          .filter({ hasText: /^買うもの$/ })
          .evaluate((e) => {
            let depth = 0;
            for (let n = e; n; n = n.parentElement) if (n.matches('ul,ol')) depth++;
            return depth;
          }),
        2,
      );
      assert.equal(await p.locator('.tiptap>ul>li').count(), 1);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });
  await check('空項目削除の番号・混在・多段階・先頭項目', async () => {
    const { p, context, errors } = await page();
    try {
      for (const html of [
        '<ul><li>親</li><li><p></p><ul><li>子<ul><li>孫</li></ul></li></ul></li><li>後続</li></ul>',
        '<ul><li>親<ul><li>既存</li></ul></li></ul><ul><li><p></p><ul><li>子<ul><li>孫</li></ul></li></ul></li></ul>',
        '<ol start="5"><li>親<ol start="10"><li>前の子</li></ol></li><li><p></p><ol start="20"><li>子</li><li>次</li></ol></li><li>後続</li></ol>',
        '<ul><li>親<ul><li>前の子</li></ul></li><li><p></p><ol start="20"><li>子</li></ol><ul><li>別の子</li></ul></li></ul>',
        '<ul><li>外側<ul><li>親<ul><li>前の子</li></ul></li><li><p></p><ul><li>子<ul><li>孫</li></ul></li></ul></li><li>後続</li></ul></li></ul>',
        '<ul><li><p></p><ul><li>子<ul><li>孫</li></ul></li></ul></li></ul>',
      ]) {
        const before = await p.evaluate((html) => {
          const e = document.querySelector('.tiptap').editor;
          e.commands.setContent(html);
          let target;
          e.state.doc.descendants((n, pos) => {
            if (n.type.name === 'listItem' && !n.firstChild.content.size && n.childCount > 1)
              target = pos + 2;
          });
          e.commands.setTextSelection(target);
          e.commands.focus();
          return {
            text: e.state.doc.textContent,
            starts: [...e.view.dom.querySelectorAll('ol')].map((n) => n.getAttribute('start')),
            depths: [...e.view.dom.querySelectorAll('p')]
              .filter((n) => n.textContent)
              .map((p) => {
                let d = 0;
                for (let n = p; n; n = n.parentElement) if (n.matches('ul,ol')) d++;
                return [p.textContent, d];
              }),
          };
        }, html);
        await p.waitForFunction(() => document.activeElement === document.querySelector('.tiptap'));
        await p.waitForTimeout(30);
        await p.keyboard.press('Backspace');
        const after = await p.evaluate(() => {
          const e = document.querySelector('.tiptap').editor;
          e.state.doc.check();
          return {
            text: e.state.doc.textContent,
            starts: [...e.view.dom.querySelectorAll('ol')].map((n) => n.getAttribute('start')),
            depths: [...e.view.dom.querySelectorAll('p')]
              .filter((n) => n.textContent)
              .map((p) => {
                let d = 0;
                for (let n = p; n; n = n.parentElement) if (n.matches('ul,ol')) d++;
                return [p.textContent, d];
              }),
          };
        });
        assert.deepEqual(after, before, html);
      }
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });
  await check('通常の文字削除・範囲削除・子のない空項目の解除', async () => {
    const { p, context, errors } = await page();
    try {
      await p.evaluate(() => {
        const e = document.querySelector('.tiptap').editor;
        e.commands.setContent(
          '<ul><li>親<ul><li>既存</li></ul></li><li><p>あ</p><ul><li>子</li></ul></li></ul>',
        );
        let target;
        e.state.doc.descendants((n, pos) => {
          if (n.isText && n.text === 'あ') target = pos + 1;
        });
        e.commands.setTextSelection(target);
        e.commands.focus();
      });
      await p.waitForFunction(() => document.activeElement === document.querySelector('.tiptap'));
      await p.keyboard.press('Backspace');
      assert.equal(await p.locator('.tiptap>ul>li').count(), 2);
      assert.equal(await p.locator('.tiptap>ul>li').last().locator('p').first().textContent(), '');
      await p.keyboard.press('Backspace');
      assert.equal(await p.locator('.tiptap>ul>li').count(), 1);
      await p.evaluate(() => {
        const e = document.querySelector('.tiptap').editor;
        e.commands.setContent('<p>あいうえお</p>');
        e.commands.setTextSelection({ from: 2, to: 4 });
      });
      await p.keyboard.press('Backspace');
      assert.equal((await p.locator('.tiptap').innerText()).trim(), 'あえお');
      await p.evaluate(() => {
        const e = document.querySelector('.tiptap').editor;
        e.commands.setContent('<ul><li><p></p></li></ul>');
        e.commands.setTextSelection(3);
      });
      await p.keyboard.press('Backspace');
      assert.equal(await p.locator('.tiptap li').count(), 0);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });
  await check('10万文字での全文処理とバー更新の重複防止', async () => {
    const { p, context } = await page();
    try {
      const perf = await p.evaluate(async () => {
        const e = document.querySelector('.tiptap').editor;
        e.commands.setContent({
          type: 'doc',
          content: Array.from({ length: 1000 }, (_, i) => ({
            type: 'paragraph',
            content: [{ type: 'text', text: i + ' ' + '長文でも気持ちよく書く。'.repeat(8) }],
          })),
        });
        e.commands.focus('end');
        await new Promise((r) => setTimeout(r, 550));
        let snapshots = 0,
          textScans = 0,
          mutations = 0;
        const json = e.getJSON.bind(e),
          text = e.getText.bind(e);
        e.getJSON = (...a) => {
          snapshots++;
          return json(...a);
        };
        e.getText = (...a) => {
          textScans++;
          return text(...a);
        };
        const o = new MutationObserver((r) => (mutations += r.length));
        o.observe(document.querySelector('.toolbar'), {
          attributes: true,
          childList: true,
          subtree: true,
        });
        for (let i = 0; i < 40; i++) e.commands.insertContent('あ');
        await new Promise((r) => setTimeout(r, 550));
        o.disconnect();
        return { snapshots, textScans, mutations };
      });
      assert.ok(perf.snapshots <= 2, JSON.stringify(perf));
      assert.ok(perf.textScans <= 2, JSON.stringify(perf));
      assert.ok(perf.mutations <= 10, JSON.stringify(perf));
    } finally {
      await context.close();
    }
  });
  await check('ホーム画面起動の設定・アイコン・コピー失敗時の案内', async () => {
    const { p, context } = await page();
    try {
      const m = await (await p.request.get(base + '/manifest.webmanifest')).json();
      assert.equal(m.display, 'standalone');
      assert.equal(m.start_url, '/');
      assert.equal(
        await p.locator('link[rel=manifest]').getAttribute('crossorigin'),
        'use-credentials',
      );
      for (const icon of m.icons) assert.ok((await p.request.get(base + icon.src)).ok());
      assert.equal(
        await p.locator('meta[name=apple-mobile-web-app-capable]').getAttribute('content'),
        'yes',
      );
      await p.evaluate(() => {
        Object.defineProperty(navigator, 'clipboard', {
          value: { writeText: () => Promise.reject(new Error('denied')) },
          configurable: true,
        });
      });
      await p.locator('#export').click();
      await p.locator('#copy').click();
      assert.match(await p.locator('#toast').innerText(), /ダウンロード/);
    } finally {
      await context.close();
    }
  });
  console.log(
    JSON.stringify(
      {
        browser: await browser.version(),
        passed: results.filter((x) => x.passed).length,
        total: results.length,
        results,
      },
      null,
      2,
    ),
  );
  if (results.some((r) => !r.passed)) process.exitCode = 1;
})()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    if (browser) await browser.close();
    await new Promise((r) => server.close(r));
  });
