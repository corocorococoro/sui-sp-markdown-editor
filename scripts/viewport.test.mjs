import { test } from 'node:test';
import assert from 'node:assert/strict';
import { visibleBounds, caretScroll, trackThumb, toolbarLayout } from '../viewport.mjs';

const mobile = {
  mobile: true,
  offset: 36,
  height: 380,
  toolbarTop: 336,
  sheet: { top: 36, bottom: 324 },
  headerBottom: 0,
};

test('iOSで画面が上にずれてもバーと本文は表示範囲に収まる', () => {
  assert.deepEqual(toolbarLayout(428, 36, 380, 80), { barTop: 336, space: 92 });
  assert.deepEqual(visibleBounds(mobile, 'caret'), { top: 48, bottom: 308 });
  assert.deepEqual(visibleBounds(mobile, 'track'), { top: 44, bottom: 316 });
});
test('キーボードを閉じるとバー下端の余白を戻す', () => {
  assert.deepEqual(toolbarLayout(0, 0, 844, 60), { barTop: 776, space: 80 });
  assert.equal(toolbarLayout(120, 0, 724, 60).barTop, 656);
  assert.equal(toolbarLayout(121, 0, 723, 60).barTop, 663);
});
test('ホーム画面の余白とキーボードのアニメーション中も画面外に出さない', () => {
  const frame = { ...mobile, sheet: { top: 86, bottom: 600 }, toolbarTop: 550 };
  assert.deepEqual(visibleBounds(frame, 'caret'), { top: 98, bottom: 388 });
  assert.deepEqual(visibleBounds(frame, 'track'), { top: 94, bottom: 408 });
});
test('PCのスクロール目印はヘッダーの下から表示する', () => {
  const frame = {
    ...mobile,
    mobile: false,
    offset: 0,
    height: 860,
    toolbarTop: 780,
    headerBottom: 64,
  };
  assert.deepEqual(visibleBounds(frame, 'track'), { top: 72, bottom: 772 });
  assert.deepEqual(visibleBounds(frame, 'caret'), { top: 12, bottom: 752 });
});
test('変換中は行の上下の余白を含め必要な距離だけスクロールする', () => {
  const bounds = visibleBounds(mobile, 'caret');
  assert.equal(caretScroll(bounds, { top: 300, bottom: 316 }, 32), 16);
  assert.equal(caretScroll(bounds, { top: 38, bottom: 54 }, 32), -18);
  assert.equal(caretScroll(bounds, { top: 284, bottom: 300 }, 32), 0);
  assert.equal(caretScroll(bounds, { top: 280, bottom: 305 }, 26), 1);
});
test('短文では目印を隠し、長文では上下の弾性スクロールを範囲内に収める', () => {
  assert.equal(trackThumb(400, 400, 400, 0), null);
  assert.equal(trackThumb(31, 400, 1000, 80), null);
  assert.deepEqual(trackThumb(400, 400, 800, -30), { height: 200, offset: 0 });
  assert.deepEqual(trackThumb(400, 400, 800, 200), { height: 200, offset: 100 });
  assert.deepEqual(trackThumb(400, 400, 10000, 9999), { height: 28, offset: 372 });
});
