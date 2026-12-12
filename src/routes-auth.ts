/** 认证相关路由：登录 / 登出 / 当前身份 / 修改自己的密码。 */
import type { Env, Role } from './types';
import {
  checkLoginRate, clearCookie, createSession, destroySession, destroySubjectSessions,
  findUser, getSession, hashPassword, resetLoginRate, sessionCookie, verifyPassword,
} from './auth';
import { clientIp, ctEqual, fail, json, readJson } from './util';

export async function handleAuthRoute(req: Request, env: Env, path: string): Promise<Response> {
  if (path === '/api/auth/login' && req.method === 'POST') return login(req, env);
  if (path === '/api/auth/logout' && req.method === 'POST') return logout(req, env);
  if (path === '/api/auth/me' && req.method === 'GET') return me(req, env);
  if (path === '/api/auth/password' && req.method === 'POST') return changePassword(req, env);
  return fail('接口不存在', 404);
}

async function login(req: Request, env: Env): Promise<Response> {
  const body = await readJson<{ username?: string; password?: string }>(req);
  const password = body?.password;
  if (typeof password !== 'string' || password.length === 0 || password.length > 128) {
    return fail('请输入密码');
  }
  const ip = clientIp(req);
  if (!(await checkLoginRate(env, ip))) {
    return fail('尝试次数过多，请 10 分钟后再试', 429);
  }

  let subject = '';
  let role: Role | null = null;
  let username = '';

  if (env.ADMIN_PASSWORD && ctEqual(password, env.ADMIN_PASSWORD)) {
    subject = 'admin'; role = 'admin'; username = 'admin';
  } else if (env.GUEST_PASSWORD && ctEqual(password, env.GUEST_PASSWORD)) {
    subject = 'guest'; role = 'guest'; username = '访客';
  } else {
    const name = (body?.username ?? '').trim();
    if (!name) return fail('账号或密码错误', 401);
    const user = await findUser(env, name);
    if (!user || user.disabled || !(await verifyPassword(password, user.password_hash))) {
      return fail('账号或密码错误', 401);
    }
    subject = `user:${user.id}`; role = 'user'; username = user.username;
  }

  await resetLoginRate(env, ip);
  const { token, ttl } = await createSession(env, subject, role);
  return json({ role, username }, 200, { 'set-cookie': sessionCookie(token, ttl) });
}

async function logout(req: Request, env: Env): Promise<Response> {
  const session = await getSession(req, env);
  if (session) await destroySession(env, session.token);
  return json({ ok: true }, 200, { 'set-cookie': clearCookie() });
}

async function me(req: Request, env: Env): Promise<Response> {
  const session = await getSession(req, env);
  if (!session) return json({ authenticated: false });
  let username = session.subject;
  if (session.role === 'admin') username = 'admin';
  else if (session.role === 'guest') username = '访客';
  else {
    const id = parseInt(session.subject.split(':')[1] ?? '', 10);
    const row = await env.DB.prepare('SELECT username FROM users WHERE id = ?').bind(id).first<{ username: string }>();
    if (!row) return json({ authenticated: false }, 200, { 'set-cookie': clearCookie() });
    username = row.username;
  }
  return json({ authenticated: true, role: session.role, username });
}

async function changePassword(req: Request, env: Env): Promise<Response> {
  const session = await getSession(req, env);
  if (!session) return fail('请先登录', 401);
  if (session.role !== 'user') {
    return fail('访客与管理员密码在 Cloudflare 环境变量中修改（Dashboard → Settings → Variables and Secrets）', 403);
  }
  const body = await readJson<{ oldPassword?: string; newPassword?: string }>(req);
  const oldPassword = body?.oldPassword ?? '';
  const newPassword = body?.newPassword ?? '';
  if (newPassword.length < 8 || newPassword.length > 128) return fail('新密码长度需为 8-128 位');
  const id = parseInt(session.subject.split(':')[1] ?? '', 10);
  const user = await env.DB.prepare('SELECT id, password_hash FROM users WHERE id = ?')
    .bind(id)
    .first<{ id: number; password_hash: string }>();
  if (!user || !(await verifyPassword(oldPassword, user.password_hash))) return fail('原密码不正确', 403);

  const hash = await hashPassword(newPassword);
  await env.DB.prepare('UPDATE users SET password_hash = ? WHERE id = ?').bind(hash, id).run();
  await destroySubjectSessions(env, session.subject); // 全部旧会话失效
  const { token, ttl } = await createSession(env, session.subject, 'user'); // 当前设备重新登录
  return json({ ok: true }, 200, { 'set-cookie': sessionCookie(token, ttl) });
}