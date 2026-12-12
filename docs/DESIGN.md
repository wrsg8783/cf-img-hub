# cf-picture-hub 设计文档

日期：2026-12-12 ｜ 状态：用户已批准（回复「可以」），仓库采用私有。

## 需求要点

- Cloudflare Workers 部署；S3（t3.storage.dev，bucket `cf-picture-hub`，region `auto`）存照片原图。
- 访客/管理员密码存环境变量；普通用户密码存 D1（PBKDF2 加盐哈希），管理员可新建/改密/注销用户。
- 拍照直传：文件名 `YY-MM-DD-孩子名-相片名.jpg`，按 `YYYYMM` 目录归档。
- 文件上传：从文件名识别日期 → 前缀日期 + 孩子名 + 原文件名；识别不出 → 批量补日期。
- 三级权限：访客只读浏览（多种模式）；用户可上传不可删；管理员全权。
- 回收站软删除，批量还原/彻底删除；浏览与管理界面分离。
- GitHub 托管，Cloudflare 连接 GitHub 部署；D1 建表提供纯 SQL。
- D1 database_id：`e1217019-d55d-4260-b93d-03934a93ae88`。

## 架构

```
浏览器 SPA（public/，Workers Static Assets，免构建）
   │ HttpOnly Cookie 会话
Cloudflare Worker（src/index.ts 统一路由）
   ├─ D1：users / sessions / children / photos / login_attempts
   └─ S3：WebCrypto 手写 SigV4 签名直连；私有桶，Worker 鉴权后流式代理读图
```

## 关键决策

1. **零重型依赖**：不用 aws-sdk（Workers 上臃肿），WebCrypto 实现 SigV4；路由自研，供应链面小、冷启动快。
2. **密码与会话**：PBKDF2-SHA256 100k 迭代加盐；会话随机令牌存 D1 + HttpOnly Cookie；改密/注销即时踢下线；登录按 IP 限速（10 次 / 10 分钟）。
3. **缩略图在浏览器端生成**（canvas → WebP ≤480px），原图不动；列表加载缩略图，点开取原图；不依赖付费图像处理。
4. **元数据全在 D1**（含软删除标记与索引），S3 只存对象：`YYYYMM/文件名`，缩略图 `thumbs/YYYYMM/文件名.webp`。
5. **回收站 = 软删除**；彻底删除才动 S3（先删对象成功再删行，失败可重试）。
6. **管理员编辑孩子/日期**：文件名与存储 key 同步重建；跨目录用 S3 copy + delete 迁移。
7. **安全加固**：SQL 全参数化；文件名白名单净化；常量时间密码比较；`_headers` 提供 CSP/nosniff 等；私有桶 + 全链路鉴权。
8. **D1 建表**：`migrations/0001_init.sql`，D1 控制台粘贴或 `wrangler d1 execute` 均可，幂等。

## 浏览模式（9 种）

照片墙 / 瀑布流 / 日历 / 时间轴 / 滑动 / 淡入淡出 / 焦点墙 / 随机 / 全屏幻灯片（秒数可调）。

---

内容由 AI 生成