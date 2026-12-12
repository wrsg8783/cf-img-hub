/** 鉴权：PBKDF2 密码哈希、D1 会话、Cookie、登录限速。 */
import type { Env, Role, Session, UserRow } from './types';
import { ctEqual, randomHex } from './util';

const PBKDF2_ITERATIONS = 100_000;
const COOKIE_NAME = 'phub_session';
const ROLE_TTL: Record<Role, number> = {
  guest: 3 * 86400,
  user: 7 * 86400,
  admin: 7 * 86400,
};

const enc = new TextEncoder();

function toHex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function pbkdf2(password: string, salt: Uint8Array, iterations: number): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: salt as BufferSource, iterations, hash: 'SHA-256' },
    key,
    256,
  );
  return toHex(bits);
}

/** 生成存储格式：pbkdf2$迭代次数$盐hex$哈希hex */
export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await pbkdf2(password, salt, PBKDF2_ITERATIONS);
  return `pbkdf2$${PBKDF2_ITERATIONS}$${toHex(salt.buffer)}$${hash}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2') return false;
  const iterations = parseInt(parts[1], 10);
  if (!Number.isInteger(iterations) || iterations < 1000 || iterations > 1_000_000) return false;
  const salt = new Uint8Array(parts[2].match(/.{2}/g)?.map((h) => parseInt(h, 16)) ?? []);
  const expected = parts[3];
  const actual = await pbkdf2(password, salt, iterations);
  return ctEqual(actual, expected);
}

export async function createSession(env: Env, subject: string, role: Role): Promise<{ token: string; ttl: number }> {
  const token = randomHex(32);
  const ttl = ROLE_TTL[role];
  const expires = Math.floor(Date.now() / 1000) + ttl;
  await env.DB.prepare('INSERT INTO sessions (token, subject, role, expires_at) VALUES (?, ?, ?, ?)')
    .bind(token, subject, role, expires)
    .run();
  // 概率性清理过期会话，避免每次登录都全表扫
  if (Math.random() < 0.1) {
    await env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(Math.floor(Date.now() / 1000)).run();
  }
  return { token, ttl };
}

export function sessionCookie(token: string, ttl: number): string {
  return `${COOKIE_NAME}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${ttl}`;
}

export function clearCookie(): string {
  return `${COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

function readCookie(req: Request, name: string): string | null {
  const header = req.headers.get('cookie');
  if (!header) return null;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0 && part.slice(0, idx).trim() === name) return part.slice(idx + 1).trim();
  }
  return null;
}

export async function getSession(req: Request, env: Env): Promise<Session | null> {
  const token = readCookie(req, COOKIE_NAME);
  if (!token || !/^[0-9a-f]{64}$/.test(token)) return null;
  const row = await env.DB.prepare('SELECT token, subject, role, expires_at FROM sessions WHERE token = ?')
    .bind(token)
    .first<Session>();
  if (!row) return null;
  if (row.expires_at < Math.floor(Date.now() / 1000)) {
    await env.DB.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run();
    return null;
  }
  return row;
}

export async function destroySession(env: Env, token: string): Promise<void> {
  await env.DB.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run();
}

/** 改密/注销时踢掉该主体的全部会话。 */
export async function destroySubjectSessions(env: Env, subject: string): Promise<void> {
  await env.DB.prepare('DELETE FROM sessions WHERE subject = ?').bind(subject).run();
}

const LOGIN_WINDOW_SEC = 600;
const LOGIN_MAX_ATTEMPTS = 10;

/** 返回 true 表示允许尝试；false 表示已限速。失败才计数，成功清零。 */
export async function checkLoginRate(env: Env, ip: string): Promise<boolean> {
  const now = Math.floor(Date.now() / 1000);
  const row = await env.DB.prepare('SELECT count, window_start FROM login_attempts WHERE ip = ?')
    .bind(ip)
    .first<{ count: number; window_start: number }>();
  if (!row || now - row.window_start > LOGIN_WINDOW_SEC) {
    await env.DB.prepare(
      'INSERT INTO login_attempts (ip, count, window_start) VALUES (?, 1, ?) ON CONFLICT(ip) DO UPDATE SET count = 1, window_start = excluded.window_start',
    )
      .bind(ip, now)
      .run();
    return true;
  }
  if (row.count >= LOGIN_MAX_ATTEMPTS) return false;
  await env.DB.prepare('UPDATE login_attempts SET count = count + 1 WHERE ip = ?').bind(ip).run();
  return true;
}

export async function resetLoginRate(env: Env, ip: string): Promise<void> {
  await env.DB.prepare('DELETE FROM login_attempts WHERE ip = ?').bind(ip).run();
}

export async function findUser(env: Env, username: string): Promise<UserRow | null> {
  return env.DB.prepare('SELECT id, username, password_hash, disabled, created_at FROM users WHERE username = ?')
    .bind(username)
    .first<UserRow>();
}