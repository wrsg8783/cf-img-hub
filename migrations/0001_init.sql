-- cf-picture-hub 初始化建表 SQL（幂等，可重复执行）
-- 执行方式一：Cloudflare Dashboard → D1 → 你的数据库 → Console，粘贴本文件全部内容执行
-- 执行方式二：npx wrangler d1 execute cf-picture-hub --remote --file=migrations/0001_init.sql

-- 普通用户（管理员/访客密码在环境变量，不入库）
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,                -- pbkdf2$迭代次数$盐hex$哈希hex
  disabled      INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 会话（随机令牌，改密/注销即时失效）
CREATE TABLE IF NOT EXISTS sessions (
  token      TEXT PRIMARY KEY,
  subject    TEXT NOT NULL,                   -- admin | guest | user:<id>
  role       TEXT NOT NULL,                   -- admin | guest | user
  expires_at INTEGER NOT NULL,                -- Unix 秒
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_sessions_subject ON sessions(subject);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

-- 孩子名单（管理员可编辑；照片上的标记是上传时的快照字符串）
CREATE TABLE IF NOT EXISTS children (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL UNIQUE,
  sort_order INTEGER NOT NULL DEFAULT 0
);

-- 照片元数据（S3 只存对象，列表/筛选/日历全靠本表索引）
CREATE TABLE IF NOT EXISTS photos (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  object_key  TEXT NOT NULL UNIQUE,           -- YYYYMM/最终文件名
  thumb_key   TEXT,                           -- thumbs/YYYYMM/最终文件名.webp
  filename    TEXT NOT NULL,                  -- 展示文件名
  base_name   TEXT NOT NULL DEFAULT '',       -- 去掉日期/孩子前缀与扩展名的主体，供管理员改名重建
  child       TEXT,                           -- 孩子名（可空）
  taken_date  TEXT NOT NULL,                  -- YYYY-MM-DD
  ym          TEXT NOT NULL,                  -- YYYYMM
  size        INTEGER NOT NULL,
  mime        TEXT NOT NULL,
  uploaded_by TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at  TEXT                            -- 软删除标记：回收站
);
CREATE INDEX IF NOT EXISTS idx_photos_ym      ON photos(ym);
CREATE INDEX IF NOT EXISTS idx_photos_taken   ON photos(taken_date);
CREATE INDEX IF NOT EXISTS idx_photos_child   ON photos(child);
CREATE INDEX IF NOT EXISTS idx_photos_deleted ON photos(deleted_at);

-- 登录限速（按 IP，防暴力破解）
CREATE TABLE IF NOT EXISTS login_attempts (
  ip           TEXT PRIMARY KEY,
  count        INTEGER NOT NULL DEFAULT 0,
  window_start INTEGER NOT NULL
);