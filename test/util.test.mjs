import assert from 'node:assert/strict';
import { parseDateFromFilename, buildFilename, sanitizeName, validDate, ymOf, extOf, stripExt, withSuffix, ctEqual } from '../src/util.ts';

// 日期识别
assert.equal(parseDateFromFilename('IMG_20261211_1234.jpg'), '2026-12-11');
assert.equal(parseDateFromFilename('2026-12-11-燕.jpg'), '2026-12-11');
assert.equal(parseDateFromFilename('2026年12月11日.jpg'), '2026-12-11');
assert.equal(parseDateFromFilename('2026_2_3.png'), '2026-02-03');
assert.equal(parseDateFromFilename('2026.12.11.webp'), '2026-12-11');
assert.equal(parseDateFromFilename('VID_20260101_000000.mp4'), '2026-01-01');
assert.equal(parseDateFromFilename('photo.jpg'), null);
assert.equal(parseDateFromFilename('20261332.jpg'), null); // 13 月非法
assert.equal(parseDateFromFilename('20260230.jpg'), null); // 2 月 30 日非法
assert.equal(parseDateFromFilename('12345678.jpg'), null);
assert.equal(parseDateFromFilename('2026-2-29.jpg'), null); // 2026 非闰年
assert.equal(parseDateFromFilename('2024-2-29.jpg'), '2024-02-29'); // 闰年合法
assert.equal(validDate(2026, 12, 11), '2026-12-11');
assert.equal(validDate(1999, 1, 1), null);

// 文件名构建（与需求示例一致）
assert.equal(buildFilename('2026-12-11', '燕', 'abdbsf', '.jpg'), '26-12-11-燕-abdbsf.jpg');
assert.equal(buildFilename('2026-11-03', null, 'IMG_0001', '.jpg'), '26-11-03-IMG_0001.jpg');
assert.equal(ymOf('2026-12-11'), '202612');

// 净化：路径穿越 / 特殊字符
const evil = sanitizeName('../../etc/passwd.jpg');
assert.ok(!evil.includes('/') && !evil.includes('..'));
assert.equal(sanitizeName('a b(c)*?.jpg'), 'abc.jpg');
assert.equal(sanitizeName('燕+abdbsf.jpg'), '燕+abdbsf.jpg');

// 扩展名与去重后缀
assert.equal(extOf('a.HEIC'), '.heic');
assert.equal(stripExt('26-12-11-燕-abc.jpg'), '26-12-11-燕-abc');
const s = withSuffix('26-12-11-燕-abc.jpg');
assert.ok(/^26-12-11-燕-abc-[a-z0-9]{4}\.jpg$/.test(s));

// 常量时间比较
assert.ok(ctEqual('abc', 'abc'));
assert.ok(!ctEqual('abc', 'abd'));
assert.ok(!ctEqual('abc', 'abcd'));

console.log('全部单元测试通过 ✓');