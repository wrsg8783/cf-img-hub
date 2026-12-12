/** 照片路由：列表 / 月份 / 日历 / 上传 / 编辑 / 软删除 / 鉴权流式读图。 */
import type { Env, PhotoRow, Session } from './types';
import { S3Client } from './s3';
import {
  buildFilename, extOf, fail, isValidDateStr, json, parseIds, placeholders,
  randomTag, readJson, sanitizeName, stripExt, withSuffix, ymOf,
} from './util';

const MAX_FILE_SIZE = 40 * 1024 * 1024; // 单张原图上限 40MB（Workers 请求体上限 100MB）
const MAX_THUMB_SIZE = 3 * 1024 * 1024;
const IMAGE_EXT_RE = /\.(jpe?g|png|webp|gif|heic|heif|avif|bmp)$/i;

interface PhotoItem {
  id: number;
  filename: string;
  child: string | null;
  takenDate: string;
  ym: string;
  size: number;
  mime: string;
  uploadedBy: string;
  createdAt: string;
  hasThumb: boolean;
}

function toItem(r: PhotoRow): PhotoItem {
  return {
    id: r.id, filename: r.filename, child: r.child, takenDate: r.taken_date, ym: r.ym,
    size: r.size, mime: r.mime, uploadedBy: r.uploaded_by, createdAt: r.created_at, hasThumb: !!r.thumb_key,
  };
}

export async function handlePhotoRoute(req: Request, env: Env, url: URL, session: Session): Promise<Response> {
  const path = url.pathname;
  if (path === '/api/photos' && req.method === 'GET') return listPhotos(env, url);
  if (path === '/api/photos/months' && req.method === 'GET') return listMonths(env);
  if (path === '/api/photos/days' && req.method === 'GET') return listDays(env, url);
  if (path === '/api/children' && req.method === 'GET') return listChildren(env);
  if (path === '/api/photos/upload' && req.method === 'POST') {
    if (session.role === 'guest') return fail('访客仅可浏览，上传请登录用户账号', 403);
    return uploadPhoto(req, env, session);
  }
  const editMatch = path.match(/^\/api\/photos\/(\d+)$/);
  if (editMatch && req.method === 'PATCH') {
    if (session.role !== 'admin') return fail('仅管理员可编辑照片', 403);
    return editPhoto(req, env, parseInt(editMatch[1], 10));
  }
  if (path === '/api/photos' && req.method === 'DELETE') {
    if (session.role !== 'admin') return fail('仅管理员可删除照片（删除进入回收站）', 403);
    return softDelete(req, env);
  }
  return fail('接口不存在', 404);
}

async function listPhotos(env: Env, url: URL): Promise<Response> {
  const where = ['deleted_at IS NULL'];
  const binds: (string | number)[] = [];
  const ym = url.searchParams.get('ym');
  if (ym && /^\d{6}$/.test(ym)) { where.push('ym = ?'); binds.push(ym); }
  const day = url.searchParams.get('day');
  if (day && isValidDateStr(day)) { where.push('taken_date = ?'); binds.push(day); }
  const child = url.searchParams.get('child');
  if (child === '__none__') where.push('(child IS NULL OR child = \'\')');
  else if (child) { where.push('child = ?'); binds.push(child); }
  const q = url.searchParams.get('q');
  if (q) { where.push('filename LIKE ?'); binds.push(`%${q.slice(0, 60)}%`); }

  const page = Math.max(1, parseInt(url.searchParams.get('page') ?? '1', 10) || 1);
  const pageSize = Math.min(200, Math.max(1, parseInt(url.searchParams.get('pageSize') ?? '60', 10) || 60));
  const clause = where.join(' AND ');

  const [countRes, itemsRes] = await env.DB.batch([
    env.DB.prepare(`SELECT COUNT(*) AS total FROM photos WHERE ${clause}`).bind(...binds),
    env.DB.prepare(
      `SELECT id, object_key, thumb_key, filename, base_name, child, taken_date, ym, size, mime, uploaded_by, created_at, deleted_at
       FROM photos WHERE ${clause} ORDER BY taken_date DESC, id DESC LIMIT ? OFFSET ?`,
    ).bind(...binds, pageSize, (page - 1) * pageSize),
  ]);
  const total = (countRes.results[0] as { total: number }).total;
  return json({ total, page, pageSize, items: (itemsRes.results as PhotoRow[]).map(toItem) });
}

async function listMonths(env: Env): Promise<Response> {
  const res = await env.DB.prepare(
    'SELECT ym, COUNT(*) AS count FROM photos WHERE deleted_at IS NULL GROUP BY ym ORDER BY ym DESC',
  ).all<{ ym: string; count: number }>();
  return json({ months: res.results });
}

async function listDays(env: Env, url: URL): Promise<Response> {
  const ym = url.searchParams.get('ym') ?? '';
  if (!/^\d{6}$/.test(ym)) return fail('请指定月份（ym=YYYYMM）');
  const res = await env.DB.prepare(
    `SELECT taken_date AS date, COUNT(*) AS count,
       (SELECT p2.id FROM photos p2 WHERE p2.taken_date = p1.taken_date AND p2.deleted_at IS NULL ORDER BY p2.id LIMIT 1) AS coverId
     FROM photos p1 WHERE ym = ? AND deleted_at IS NULL GROUP BY taken_date ORDER BY taken_date`,
  ).bind(ym).all<{ date: string; count: number; coverId: number }>();
  return json({ days: res.results });
}

async function listChildren(env: Env): Promise<Response> {
  const res = await env.DB.prepare('SELECT name FROM children ORDER BY sort_order, id').all<{ name: string }>();
  return json({ names: res.results.map((r) => r.name) });
}

async function uploadPhoto(req: Request, env: Env, session: Session): Promise<Response> {
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return fail('请求格式错误：需要 multipart/form-data');
  }
  // workers-types 目前把 FormData.get 声明为 string|null，运行时文件条目实际是 File，故显式断言
  const file = form.get('file') as unknown as File | string | null;
  if (!file || typeof file === 'string' || file.size === 0) return fail('缺少图片文件');
  if (file.size > MAX_FILE_SIZE) return fail('单张图片不能超过 40MB');
  if (!/^image\//.test(file.type) && !IMAGE_EXT_RE.test(file.name)) return fail('仅支持图片文件');

  const takenDate = form.get('takenDate');
  if (!isValidDateStr(takenDate)) return fail('拍摄日期无效（需 YYYY-MM-DD）');
  const child = sanitizeName(String(form.get('child') ?? '')) || null;
  const base = sanitizeName(String(form.get('base') ?? '')) || randomTag();
  let filename = sanitizeName(String(form.get('filename') ?? ''));
  if (!filename) filename = buildFilename(takenDate, child, base, extOf(file.name));
  if (!IMAGE_EXT_RE.test(filename)) filename = stripExt(filename) + extOf(file.name);

  const ym = ymOf(takenDate);
  let key = `${ym}/${filename}`;
  for (let i = 0; i < 6; i++) {
    const exists = await env.DB.prepare('SELECT id FROM photos WHERE object_key = ?').bind(key).first();
    if (!exists) break;
    if (i === 5) return fail('文件名冲突过多，请更换相片名', 409);
    filename = withSuffix(filename);
    key = `${ym}/${filename}`;
  }

  const s3 = new S3Client(env);
  const body = await file.arrayBuffer();
  await s3.put(key, body, file.type || 'image/jpeg');

  // 缩略图失败不阻塞原图入库（HEIC 等浏览器无法解码时无缩略图，列表回退原图）
  let thumbKey: string | null = null;
  const thumb = form.get('thumb') as unknown as File | string | null;
  if (thumb && typeof thumb !== 'string' && thumb.size > 0 && thumb.size <= MAX_THUMB_SIZE) {
    try {
      thumbKey = `thumbs/${ym}/${filename}.webp`;
      await s3.put(thumbKey, await thumb.arrayBuffer(), 'image/webp');
    } catch (e) {
      console.error('thumb upload failed:', e);
      thumbKey = null;
    }
  }

  const res = await env.DB.prepare(
    `INSERT INTO photos (object_key, thumb_key, filename, base_name, child, taken_date, ym, size, mime, uploaded_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(key, thumbKey, filename, base, child, takenDate, ym, file.size, file.type || 'image/jpeg', session.subject)
    .run();
  const id = res.meta.last_row_id as number;
  return json({
    id, filename, child, takenDate, ym, size: file.size,
    mime: file.type || 'image/jpeg', uploadedBy: session.subject, hasThumb: !!thumbKey,
  }, 201);
}

async function editPhoto(req: Request, env: Env, id: number): Promise<Response> {
  const body = await readJson<{ child?: string; takenDate?: string }>(req);
  if (!body || (body.child === undefined && body.takenDate === undefined)) return fail('无可更新字段');
  const row = await env.DB.prepare('SELECT * FROM photos WHERE id = ?').bind(id).first<PhotoRow>();
  if (!row) return fail('照片不存在', 404);

  const newDate = body.takenDate !== undefined ? body.takenDate : row.taken_date;
  if (!isValidDateStr(newDate)) return fail('拍摄日期无效');
  const newChild = body.child !== undefined ? sanitizeName(body.child) || null : row.child;
  const ext = extOf(row.filename);
  const base = row.base_name || stripExt(row.filename);
  const newYm = ymOf(newDate);
  let filename = buildFilename(newDate, newChild, base, ext);
  let key = `${newYm}/${filename}`;
  const s3 = new S3Client(env);

  if (key !== row.object_key) {
    for (let i = 0; i < 6; i++) {
      const exists = await env.DB.prepare('SELECT id FROM photos WHERE object_key = ? AND id != ?').bind(key, id).first();
      if (!exists) break;
      if (i === 5) return fail('文件名冲突过多', 409);
      filename = withSuffix(filename);
      key = `${newYm}/${filename}`;
    }
    await s3.copy(row.object_key, key);
    let newThumb: string | null = null;
    if (row.thumb_key) {
      newThumb = `thumbs/${newYm}/${filename}.webp`;
      try {
        await s3.copy(row.thumb_key, newThumb);
      } catch (e) {
        console.error('thumb copy failed:', e);
        newThumb = null;
      }
    }
    await env.DB.prepare(
      'UPDATE photos SET object_key = ?, thumb_key = ?, filename = ?, child = ?, taken_date = ?, ym = ? WHERE id = ?',
    ).bind(key, newThumb, filename, newChild, newDate, newYm, id).run();
    // 旧对象删除失败仅产生孤儿对象，不影响数据正确性；记录日志便于排查
    try {
      await s3.delete(row.object_key);
      if (row.thumb_key) await s3.delete(row.thumb_key);
    } catch (e) {
      console.error('old object cleanup failed:', e);
    }
  } else {
    await env.DB.prepare('UPDATE photos SET filename = ?, child = ?, taken_date = ? WHERE id = ?')
      .bind(filename, newChild, newDate, id)
      .run();
  }
  return json({ ok: true, id, filename, child: newChild, takenDate: newDate, ym: newYm });
}

async function softDelete(req: Request, env: Env): Promise<Response> {
  const body = await readJson<{ ids?: unknown }>(req);
  const ids = parseIds(body?.ids);
  if (!ids) return fail('ids 无效（1-500 个正整数）');
  const res = await env.DB.prepare(
    `UPDATE photos SET deleted_at = datetime('now') WHERE id IN (${placeholders(ids.length)}) AND deleted_at IS NULL`,
  ).bind(...ids).run();
  return json({ ok: true, moved: res.meta.changes });
}

/** 鉴权后流式代理 S3 对象。私有桶，任何读图都必须带有效会话。 */
export async function handleImage(req: Request, env: Env, url: URL, session: Session): Promise<Response> {
  if (req.method !== 'GET' && req.method !== 'HEAD') return fail('方法不允许', 405);
  const m = url.pathname.match(/^\/img\/(\d+)$/);
  if (!m) return fail('图片不存在', 404);
  const row = await env.DB.prepare('SELECT * FROM photos WHERE id = ?').bind(parseInt(m[1], 10)).first<PhotoRow>();
  if (!row) return fail('图片不存在', 404);
  if (row.deleted_at && session.role !== 'admin') return fail('图片不存在', 404);

  const wantThumb = url.searchParams.get('t') === '1' && row.thumb_key;
  const key = wantThumb ? row.thumb_key! : row.object_key;
  const s3 = new S3Client(env);
  const upstream = await s3.get(key, req.headers.get('range') ?? undefined);
  if (upstream.status === 404 || upstream.status === 403) return fail('图片文件缺失，请联系管理员', 404);
  if (!upstream.ok && upstream.status !== 206) return fail('读取图片失败', 502);

  const headers = new Headers();
  headers.set('content-type', wantThumb ? 'image/webp' : row.mime);
  headers.set('cache-control', 'private, max-age=86400');
  headers.set('accept-ranges', 'bytes');
  headers.set('x-content-type-options', 'nosniff');
  for (const h of ['etag', 'content-length', 'content-range', 'last-modified']) {
    const v = upstream.headers.get(h);
    if (v) headers.set(h, v);
  }
  if (url.searchParams.get('download') === '1') {
    headers.set('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(row.filename)}`);
  }
  return new Response(req.method === 'HEAD' ? null : upstream.body, { status: upstream.status, headers });
}