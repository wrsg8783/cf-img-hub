/** 通用工具：响应、日期识别、文件名净化与构建。所有函数均为纯函数或无副作用。 */

export function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}

export function fail(message: string, status = 400): Response {
  return json({ error: message }, status);
}

export async function readJson<T = Record<string, unknown>>(req: Request): Promise<T | null> {
  try {
    return (await req.json()) as T;
  } catch {
    return null;
  }
}

export const pad = (n: number): string => String(n).padStart(2, '0');

/** 校验并规范化为 YYYY-MM-DD；非法日期（含 2 月 30 日这类）返回 null。 */
export function validDate(y: number, m: number, d: number): string | null {
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return null;
  if (y < 2000 || y > 2099 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

export function isValidDateStr(s: unknown): s is string {
  if (typeof s !== 'string') return false;
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return !!m && validDate(+m[1], +m[2], +m[3]) !== null;
}

/** 从文件名识别拍摄日期。支持 2026-12-11 / 2026_12_11 / 2026.12.11 / 20261211 / IMG_20261211 / 2026年12月11日 等。 */
const DATE_PATTERNS: RegExp[] = [
  /(20\d{2})[-_.](\d{1,2})[-_.](\d{1,2})/,
  /(20\d{2})年(\d{1,2})月(\d{1,2})日?/,
  /(?<!\d)(20\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?!\d)/,
];

export function parseDateFromFilename(name: string): string | null {
  for (const re of DATE_PATTERNS) {
    const m = name.match(re);
    if (m) {
      const d = validDate(+m[1], +m[2], +m[3]);
      if (d) return d;
    }
  }
  return null;
}

export const ymOf = (date: string): string => date.slice(0, 4) + date.slice(5, 7);
export const shortDate = (date: string): string => date.slice(2, 4) + '-' + date.slice(5, 7) + '-' + date.slice(8, 10);

/**
 * 文件名白名单净化：仅保留 Unicode 字母/数字（含中文）、- _ . +。
 * 去掉路径分隔符、空白、控制字符与 URL 特殊字符，杜绝路径穿越与 SigV4 编码歧义。
 */
export function sanitizeName(name: string): string {
  return name.replace(/[^\p{L}\p{N}\-_.+]/gu, '').replace(/\.{2,}/g, '.').slice(0, 120);
}

export function randomHex(bytes: number): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return [...buf].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function randomTag(len = 5): string {
  const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
  const buf = new Uint8Array(len);
  crypto.getRandomValues(buf);
  return [...buf].map((b) => chars[b % chars.length]).join('');
}

/** 构建最终文件名：YY-MM-DD[-孩子名][-主体].ext */
export function buildFilename(date: string, child: string | null, base: string, ext: string): string {
  const parts = [shortDate(date)];
  if (child) parts.push(child);
  parts.push(base || randomTag());
  return sanitizeName(parts.join('-') + ext);
}

export function extOf(filename: string): string {
  const m = filename.match(/\.[A-Za-z0-9]{2,5}$/);
  return m ? m[0].toLowerCase() : '.jpg';
}

export function stripExt(filename: string): string {
  return filename.replace(/\.[A-Za-z0-9]{2,5}$/, '');
}

/** 在扩展名前插入随机后缀，用于 key 冲突去重。 */
export function withSuffix(filename: string): string {
  return stripExt(filename) + '-' + randomTag(4) + extOf(filename);
}

/** 常量时间字符串比较，防时序侧信道。 */
export function ctEqual(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a);
  const eb = new TextEncoder().encode(b);
  if (ea.length !== eb.length) return false;
  let diff = 0;
  for (let i = 0; i < ea.length; i++) diff |= ea[i] ^ eb[i];
  return diff === 0;
}

export function clientIp(req: Request): string {
  return req.headers.get('cf-connecting-ip') || req.headers.get('x-forwarded-for') || 'unknown';
}

export function parseIds(v: unknown, max = 500): number[] | null {
  if (!Array.isArray(v) || v.length === 0 || v.length > max) return null;
  const ids = v.filter((x) => Number.isInteger(x) && x > 0) as number[];
  return ids.length === v.length ? ids : null;
}

export function placeholders(n: number): string {
  return Array(n).fill('?').join(',');
}