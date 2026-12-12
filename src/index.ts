/**
 * cf-picture-hub 入口：统一路由 + 鉴权门禁 + 错误映射。
 * 静态资源由 Workers Static Assets 直接分发；/api/* 与 /img/* 进入本 Worker。
 */
import type { Env } from './types';
import { getSession } from './auth';
import { handleAuthRoute } from './routes-auth';
import { handleImage, handlePhotoRoute } from './routes-photos';
import { handleAdminRoute } from './routes-admin';
import { fail, json } from './util';

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    try {
      if (path === '/api/health' && request.method === 'GET') return health(env);
      if (path.startsWith('/api/auth/')) return await handleAuthRoute(request, env, path);

      if (path.startsWith('/api/') || path.startsWith('/img/')) {
        const session = await getSession(request, env);
        if (!session) return fail('请先登录', 401);

        if (path.startsWith('/img/')) return await handleImage(request, env, url, session);
        if (
          path === '/api/photos' || path.startsWith('/api/photos/') ||
          (path === '/api/children' && request.method === 'GET')
        ) {
          return await handlePhotoRoute(request, env, url, session);
        }
        // 其余 API（用户管理 / 名单编辑 / 回收站）仅管理员
        if (session.role !== 'admin') return fail('需要管理员权限', 403);
        return await handleAdminRoute(request, env, url);
      }

      return env.ASSETS.fetch(request);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (msg.includes('no such table')) {
        return fail('数据库尚未初始化：请在 D1 控制台执行 migrations/0001_init.sql（见 README 部署步骤）', 503);
      }
      if (msg.startsWith('S3 ')) {
        console.error('S3 error:', msg);
        return fail('对象存储访问失败，请检查 S3 密钥与桶配置', 502);
      }
      console.error('Unhandled error:', msg, e instanceof Error ? e.stack : '');
      return fail('服务器内部错误', 500);
    }
  },
} satisfies ExportedHandler<Env>;

/** 部署自检：不暴露任何敏感信息，只报告配置/建表是否就绪。 */
async function health(env: Env): Promise<Response> {
  let dbReady = false;
  try {
    await env.DB.prepare('SELECT COUNT(*) AS c FROM users').first();
    dbReady = true;
  } catch {
    dbReady = false;
  }
  return json({
    ok: dbReady,
    dbInitialized: dbReady,
    secretsConfigured: {
      adminPassword: !!env.ADMIN_PASSWORD,
      guestPassword: !!env.GUEST_PASSWORD,
      s3Keys: !!env.S3_ACCESS_KEY_ID && !!env.S3_SECRET_ACCESS_KEY,
    },
  });
}