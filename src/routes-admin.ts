/** 管理员路由：用户管理、孩子名单、回收站。全部要求 admin 角色。 */
import type { Env, PhotoRow } from './types';
import { hashPassword, destroySubjectSessions } from './auth';
import { S3Client } from './s3';
import { fail, json, parseIds, placeholders, readJson, sanitizeName } from './util';

const USERNAME_RE = /^[A-Za-z0-9_\-\u4e00-\u9fa5]{2,32}$/;

export async function handleAdminRoute(req: Request, env: Env, url: URL): Promise<Response> {
  const path = url.pathname;
  if (path === '/api/users' && req.method === 'GET') return listUsers(env);
  if (path === '/api/users' && req.method === 'POST') return createUser(req, env);
  const pwMatch = path.match(/^\/api\/users\/(\d+)\/password$/);
  if (pwMatch && req.method === 'POST') return resetPassword(req, env, parseInt(pwMatch[1], 10));
  const delMatch = path.match(/^\/api\/users\/(\d+)$/);
  if (delMatch && req.method === 'DELETE') return deleteUser(env, parseInt(delMatch[1], 10));
  if (path === '/api/children' && req.method === 'PUT') return saveChildren(req, env);
  if (path === '/api/trash' && req.method === 'GET') return listTrash(env, url);
  if (path === '/api/trash/restore' && req.method === 'POST') return restore(req, env);
  if (path === '/api/trash/purge' && req.method === 'POST') return purge(req, env);
  return fail('接口不存在', 404);
}

async function listUsers(env: Env): Promise<Response> {
  const res = await env.DB.prepare('SELECT id, username, disabled, created_at FROM users ORDER BY id').all();
  return json({ users: res.results });
}

async function createUser(req: Request, env: Env): Promise<Response> {
  const body = await readJson<{ username?: string; password?: string }>(req);
  const username = (body?.username ?? '').trim();
  const password = body?.password ?? '';
  if (!USERNAME_RE.test(username)) return fail('用户名需为 2-32 位字母/数字/下划线/中划线/中文');
  if (username === 'admin' || username === '访客') return fail('该用户名为系统保留');
  if (password.length < 8 || password.length > 128) return fail('密码长度需为 8-128 位');
  const hash = await hashPassword(password);
  try {
    const res = await env.DB.prepare('INSERT INTO users (username, password_hash) VALUES (?, ?)')
      .bind(username, hash)
      .run();
    return json({ id: res.meta.last_row_id, username }, 201);
  } catch (e) {
    if (String(e).includes('UNIQUE')) return fail('用户名已存在', 409);
    throw e;
  }
}

async function resetPassword(req: Request, env: Env, id: number): Promise<Response> {
  const body = await readJson<{ password?: string }>(req);
  const password = body?.password ?? '';
  if (password.length < 8 || password.length > 128) return fail('密码长度需为 8-128 位');
  const user = await env.DB.prepare('SELECT id FROM users WHERE id = ?').bind(id).first();
  if (!user) return fail('用户不存在', 404);
  const hash = await hashPassword(password);
  await env.DB.prepare('UPDATE users SET password_hash = ? WHERE id = ?').bind(hash, id).run();
  await destroySubjectSessions(env, `user:${id}`); // 改密后所有旧会话失效
  return json({ ok: true });
}

async function deleteUser(env: Env, id: number): Promise<Response> {
  const user = await env.DB.prepare('SELECT id FROM users WHERE id = ?').bind(id).first();
  if (!user) return fail('用户不存在', 404);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM users WHERE id = ?').bind(id),
    env.DB.prepare('DELETE FROM sessions WHERE subject = ?').bind(`user:${id}`),
  ]);
  return json({ ok: true });
}

async function saveChildren(req: Request, env: Env): Promise<Response> {
  const body = await readJson<{ names?: unknown }>(req);
  if (!Array.isArray(body?.names)) return fail('names 需为数组');
  const names: string[] = [];
  for (const raw of body.names as unknown[]) {
    const name = sanitizeName(String(raw ?? ''));
    if (!name) continue;
    if (name.length > 20) return fail('孩子名最长 20 字');
    if (!names.includes(name)) names.push(name);
  }
  if (names.length > 50) return fail('名单最多 50 人');
  const stmts = [env.DB.prepare('DELETE FROM children')];
  names.forEach((name, i) => {
    stmts.push(env.DB.prepare('INSERT INTO children (name, sort_order) VALUES (?, ?)').bind(name, i));
  });
  await env.DB.batch(stmts);
  return json({ ok: true, names });
}

async function listTrash(env: Env, url: URL): Promise<Response> {
  const page = Math.max(1, parseInt(url.searchParams.get('page') ?? '1', 10) || 1);
  const pageSize = Math.min(200, Math.max(1, parseInt(url.searchParams.get('pageSize') ?? '60', 10) || 60));
  const [countRes, itemsRes] = await env.DB.batch([
    env.DB.prepare('SELECT COUNT(*) AS total FROM photos WHERE deleted_at IS NOT NULL'),
    env.DB.prepare(
      `SELECT id, filename, child, taken_date, ym, size, mime, deleted_at, thumb_key FROM photos
       WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC, id DESC LIMIT ? OFFSET ?`,
    ).bind(pageSize, (page - 1) * pageSize),
  ]);
  const items = (itemsRes.results as Array<Record<string, unknown>>).map((r) => ({
    id: r.id, filename: r.filename, child: r.child, takenDate: r.taken_date, ym: r.ym,
    size: r.size, mime: r.mime, deletedAt: r.deleted_at, hasThumb: !!r.thumb_key,
  }));
  return json({ total: (countRes.results[0] as { total: number }).total, page, pageSize, items });
}

async function restore(req: Request, env: Env): Promise<Response> {
  const body = await readJson<{ ids?: unknown }>(req);
  const ids = parseIds(body?.ids);
  if (!ids) return fail('ids 无效');
  const res = await env.DB.prepare(
    `UPDATE photos SET deleted_at = NULL WHERE id IN (${placeholders(ids.length)}) AND deleted_at IS NOT NULL`,
  ).bind(...ids).run();
  return json({ ok: true, restored: res.meta.changes });
}

/** 彻底删除：先删 S3 对象，成功后才删 D1 行；失败的保留在回收站可重试。 */
async function purge(req: Request, env: Env): Promise<Response> {
  const body = await readJson<{ ids?: unknown }>(req);
  const ids = parseIds(body?.ids);
  if (!ids) return fail('ids 无效');
  const res = await env.DB.prepare(
    `SELECT id, object_key, thumb_key FROM photos WHERE id IN (${placeholders(ids.length)}) AND deleted_at IS NOT NULL`,
  ).bind(...ids).all<Pick<PhotoRow, 'id' | 'object_key' | 'thumb_key'>>();
  const s3 = new S3Client(env);
  let purged = 0;
  const failed: number[] = [];
  for (const row of res.results) {
    try {
      await s3.delete(row.object_key);
      if (row.thumb_key) await s3.delete(row.thumb_key);
      await env.DB.prepare('DELETE FROM photos WHERE id = ?').bind(row.id).run();
      purged++;
    } catch (e) {
      console.error(`purge failed for photo ${row.id}:`, e);
      failed.push(row.id);
    }
  }
  return json({ ok: failed.length === 0, purged, failed });
}