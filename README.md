# cf-picture-hub · 拾光相册

家庭私有相册，跑在 **Cloudflare Workers** 上：**D1** 存元数据与用户，**S3 兼容存储**（Tigris `t3.storage.dev`）存照片原图。给孩子拍照直传、批量上传自动识别日期、按年月归档、三级权限、回收站、9 种浏览模式。

## 功能一览

| 模块 | 说明 |
|---|---|
| 拍照直传 | 手机一键调起相机，原图上传；文件名 `YY-MM-DD-孩子名-相片名.jpg`（如 `26-12-11-燕-abdbsf.jpg`） |
| 文件上传 | 单张/批量/拖拽；自动从文件名识别日期（`2026-12-11`、`20261211`、`IMG_20261211`、`2026年12月11日` 等），识别不出可批量补日期；最终文件名 = 日期前缀 + 孩子名 + 原文件名 |
| 归档 | 按拍摄年月存入 `YYYYMM/` 目录（如 `202611/`），缩略图在 `thumbs/YYYYMM/` |
| 权限 | **访客**（密码在环境变量）只读浏览；**用户**（管理员创建，密码 PBKDF2 哈希存 D1）可浏览+上传、可改自己密码、不可删除；**管理员 admin**（密码在环境变量）全权 |
| 浏览模式 | 照片墙 / 瀑布流 / 日历 / 时间轴 / 滑动 / 淡入淡出 / 焦点墙 / 随机 / 全屏幻灯片（秒数可调），支持月份、孩子、文件名筛选 |
| 回收站 | 管理员删除 = 软删除进回收站；批量还原 / 批量彻底删除（彻底删除才动 S3） |
| 管理界面 | 与浏览页分离：拍照上传、文件上传、用户管理（新建/重置密码/注销）、孩子名单编辑、回收站 |
| 安全 | 私有桶 + Worker 鉴权流式读图；HttpOnly Cookie 会话；改密/注销即时踢下线；登录按 IP 限速；SQL 全参数化；文件名白名单净化；CSP 等安全响应头 |

## 技术架构

```
浏览器 SPA（public/，零依赖原生 JS，Workers Static Assets 分发）
   │ HttpOnly Cookie 会话
Cloudflare Worker（src/，TypeScript）
   ├─ D1：users / sessions / children / photos / login_attempts
   └─ S3：WebCrypto 手写 SigV4 签名直连（无 aws-sdk 依赖）
```

- 缩略图在**浏览器端**生成（canvas → WebP ≤480px），原图不动、不依赖付费图像处理；HEIC 等浏览器解不了码的格式自动回退用原图展示。
- 照片列表/日历/筛选全部走 D1 索引，S3 只在读写图片时访问，快且省请求费。

---

## 部署指南（Cloudflare 连接 GitHub，全程网页操作）

### 第 0 步：准备 S3（Tigris）

1. 登录 [Tigris 控制台](https://console.storage.dev/)（可用 GitHub 账号登录），创建桶 **`cf-picture-hub`**（私有，不要开公开访问）。
2. 创建 Access Key，记下 **Access Key ID** 和 **Secret Access Key**。
3. Endpoint 固定 `https://t3.storage.dev`，Region 固定 `auto`（已写入 `wrangler.toml`，无需改）。

### 第 1 步：D1 建表

你的 D1 数据库 ID 已配置在 `wrangler.toml`（`e1217019-d55d-4260-b93d-03934a93ae88`）。二选一执行建表：

**方式 A（推荐，纯网页）**：Cloudflare Dashboard → **Storage & Databases → D1** → 你的数据库 → **Console**，把 [`migrations/0001_init.sql`](migrations/0001_init.sql) 的全部内容粘贴进去执行。SQL 幂等，重复执行无害。

**方式 B（命令行）**：

```bash
npm install
npx wrangler d1 execute cf-picture-hub --remote --file=migrations/0001_init.sql
```

> 若你的 D1 数据库名称不是 `cf-picture-hub`，把 `wrangler.toml` 里的 `database_name` 改成实际名称（绑定以 `database_id` 为准）。

### 第 2 步：Cloudflare 连接 GitHub 创建 Worker

1. Cloudflare Dashboard → **Workers & Pages** → **Create** → **Import a repository**（连接 GitHub，授权访问 `cf-picture-hub` 仓库）。
2. 选择仓库 `wrsg8781/cf-picture-hub`，项目名填 `cf-picture-hub`。
3. 构建配置：
   - **Build command**：留空（本项目无需构建，wrangler 直接打包 TS）
   - **Deploy command**：`npx wrangler deploy`
4. 点击部署。首次部署会因缺 Secret 无法登录，属预期，继续第 3 步。

### 第 3 步：配置 Secret（敏感信息，绝不进代码库）

Dashboard → Workers → `cf-picture-hub` → **Settings → Variables and Secrets**，添加 4 个 **Secret**：

| 名称 | 值 |
|---|---|
| `S3_ACCESS_KEY_ID` | Tigris 的 Access Key ID |
| `S3_SECRET_ACCESS_KEY` | Tigris 的 Secret Access Key |
| `ADMIN_PASSWORD` | 管理员密码（自己定，建议 12 位以上强密码） |
| `GUEST_PASSWORD` | 访客密码（发给家人浏览用） |

非敏感配置（`S3_BUCKET` / `S3_ENDPOINT` / `S3_REGION`）已按你的要求直接写在 `wrangler.toml`。

保存后触发一次重新部署（Deployments → Retry deployment，或向仓库推送任意提交）。

### 第 4 步：验证与使用

1. 打开 `https://cf-picture-hub.<你的子域>.workers.dev/api/health`，应看到：
   ```json
   {"ok":true,"dbInitialized":true,"secretsConfigured":{"adminPassword":true,"guestPassword":true,"s3Keys":true}}
   ```
   哪项是 `false` 就补哪项。
2. 打开站点首页：
   - 输入**管理员密码**（用户名留空）→ 管理页创建普通用户、编辑孩子名单；
   - 把**访客密码**发给家人 → 只能浏览；
   - 普通用户用账号密码登录 → 可拍照/上传、改自己密码。
3. 手机浏览器「添加到主屏幕」可获得接近原生 App 的体验（已带 PWA manifest）。

### 本地开发（可选）

```bash
npm install
cp .dev.vars.example .dev.vars   # 填入本地开发用的密钥
npm run db:init:local            # 本地 D1 建表
npm run dev                      # http://localhost:8787
```

---

## 权限矩阵

| 能力 | 访客 | 用户 | 管理员 |
|---|:-:|:-:|:-:|
| 浏览照片（全部模式） | ✅ | ✅ | ✅ |
| 下载原图 | ✅ | ✅ | ✅ |
| 拍照直传 / 文件上传 | ❌ | ✅ | ✅ |
| 修改自己的密码 | ❌（密码在环境变量） | ✅ | ❌（密码在环境变量） |
| 编辑照片（孩子/日期，自动迁移目录） | ❌ | ❌ | ✅ |
| 删除照片（进回收站） | ❌ | ❌ | ✅ |
| 回收站还原 / 彻底删除 | ❌ | ❌ | ✅ |
| 新建 / 重置密码 / 注销用户 | ❌ | ❌ | ✅ |
| 编辑孩子名单 | ❌ | ❌ | ✅ |

## 存储布局

```
cf-picture-hub（S3 桶，私有）
├── 202611/26-11-03-燕-abcde.jpg          ← 原图，按拍摄年月归档
├── 202612/26-12-11-燕-abdbsf.jpg
└── thumbs/202612/26-12-11-燕-abdbsf.jpg.webp  ← 浏览器端生成的 WebP 缩略图
```

## 安全设计说明

- **照片不外泄**：桶私有，所有图片经 Worker 校验会话后流式转发；访客也必须输密码。
- **密码**：访客/管理员密码只存在 Cloudflare Secret；普通用户密码 PBKDF2-SHA256（10 万次迭代 + 随机盐）存 D1，不可还原；登录按 IP 限速（10 次/10 分钟），比较用常量时间算法。
- **会话**：256 位随机令牌存 D1，HttpOnly + Secure + SameSite=Lax Cookie；改密/重置/注销立即失效全部旧会话。
- **注入与路径穿越**：SQL 全参数化；文件名白名单净化（仅 Unicode 字母数字与 `-_.+`）。
- **响应头**：CSP、nosniff、X-Frame-Options、Referrer-Policy 见 `public/_headers`。
- 访客/管理员密码请通过 Dashboard 修改，改完即时生效（旧会话仍在有效期内，如需立即踢掉可在 D1 清空 `sessions` 表）。

## 常见问题

- **上传 HEIC 后列表显示慢？** iPhone 的 HEIC 浏览器无法解码生成缩略图，列表回退加载原图。建议 iPhone 相机设置「格式 → 兼容性最佳」（拍 JPEG），或在相册分享时选「自动」转 JPEG。
- **单张上限？** 40MB（Workers 请求体上限 100MB，留足余量）。
- **删除会立即释放空间吗？** 删除进回收站不释放；「彻底删除」才删 S3 对象。
- **修改访客密码后家人还能看？** 已登录会话在有效期内仍可用；要立即失效，在 D1 Console 执行 `DELETE FROM sessions WHERE role='guest';`。

## 目录结构

```
├── wrangler.toml            # Workers 配置（含你指定的 S3/D1 参数）
├── migrations/0001_init.sql # D1 建表 SQL（幂等）
├── src/                     # Worker 后端（TypeScript）
│   ├── index.ts             # 入口路由 + 错误映射 + /api/health 自检
│   ├── auth.ts              # PBKDF2 / 会话 / 登录限速
│   ├── s3.ts                # WebCrypto SigV4 S3 客户端
│   ├── routes-auth.ts       # 登录 / 登出 / 改密
│   ├── routes-photos.ts     # 照片列表 / 上传 / 编辑 / 读图代理
│   ├── routes-admin.ts      # 用户 / 名单 / 回收站
│   ├── util.ts              # 日期识别 / 文件名规则等纯函数
│   └── types.ts
├── public/                  # 前端 SPA（零依赖原生 JS）
│   ├── index.html / app.js / style.css
│   ├── _headers             # 安全响应头
│   └── manifest.webmanifest / icon.svg
└── docs/DESIGN.md           # 设计文档
```

## License

MIT