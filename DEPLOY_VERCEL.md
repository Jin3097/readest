# Vercel 免费部署与 iOS PWA 使用指南（个人版「阅读器」）

本分支基于 [readest/readest](https://github.com/readest/readest)（AGPL-3.0）做了个人版轻量化定制：

- 默认开启 `SELF_HOSTED=true`（无需部署 Supabase，无需登录 Readest 官方账号即可解锁全部本地阅读与第三方同步功能）
- 默认语言回落简体中文（`zh-CN`），iOS 主屏幕图标与标题定制为 **`阅读器`**
- 隐藏官方云端登录、会员付费升级与桌面端下载推广入口，突出第三方多设备同步设置
- 优化中文 TXT 编码自动识别（UTF-8 / GB18030 / GBK / Big5 / UTF-16）与中文网文章节目录拆分
- 内置防 SSRF 的 `/api/webdav-proxy` 代理，解决 iOS Safari / 浏览器连接坚果云等 WebDAV 的跨域（CORS）问题

---

## 一、Vercel 免费版一键部署

1. 打开 [Vercel Dashboard](https://vercel.com/new) 并登录你的 GitHub 账号。
2. 点击 **Add New → Project**，导入仓库 **`Jin3097/readest`**。
3. **关键配置（只需改这一项）**：
   - **Root Directory**：点击 `Edit`，选择 **`apps/readest-app`**。
   - 其余设置（`Framework Preset: Next.js`、`Install Command`、`Build Command`）会由仓库内的 `apps/readest-app/vercel.json` 自动接管：
     - Install Command: `pnpm install --frozen-lockfile`
     - Build Command: `NODE_OPTIONS=--max-old-space-size=5120 pnpm build-vercel`
   - **Environment Variables**：**无需填写任何环境变量**（`NEXT_PUBLIC_APP_PLATFORM=web`、`SELF_HOSTED=true`、`NEXT_PUBLIC_SELF_HOSTED=true` 已内置于 `.env.web` 与 `next.config.mjs`）。
4. 点击 **Deploy**，等待构建完成即可获得专属 HTTPS 域名（如 `https://your-reader.vercel.app`）。

> 提示：后续向 `Jin3097/readest` 推送更新时，Vercel 会自动重新构建并发布。

---

## 二、添加到 iPhone / iPad 主屏幕（全屏离线 PWA）

1. 在 iPhone / iPad 上用 **Safari** 打开你部署好的 Vercel 网址。
2. 点击底部工具栏的 **分享** 按钮（方框带向上箭头）。
3. 向下滑动，选择 **添加到主屏幕**，确认名称为 **`阅读器`**，点击右上角 **添加**。
4. 回到主屏幕点击 **`阅读器`** 图标即可全屏独立运行：
   - 书籍文件、阅读进度、书签和设置默认保存在本地浏览器 IndexedDB 中，支持离线打开与阅读。
   - 也随时可以在菜单 **高级设置 → 备份与恢复** 手动导出/导入整库备份。

---

## 三、多设备同步配置（同步书籍文件 + 阅读进度 + 笔记）

无需自建服务器，本阅读器支持多设备（iPhone / iPad / 电脑浏览器）双向同步**书籍文件、阅读进度、书签和笔记**。在任意设备的书架右上角菜单点击 **同步设置**（或 **设置 → 集成 → 云同步**）即可配置。

### 方案 A（推荐）：Cloudflare R2（S3 兼容，免费 10GB，支持大体积 EPUB/PDF）

浏览器直接与 R2 通信，**不经过 Vercel 4.5 MB 单次请求体积限制**，最适合同步大量图书或大体积 EPUB / PDF。

#### 1. 创建 R2 存储桶与 API 密钥
1. 登录 [Cloudflare Dashboard](https://dash.cloudflare.com/) → 左侧进入 **R2 Object Storage**。
2. 创建一个 Bucket（例如名称填 `readest`）。
3. 在 R2 首页右侧点击 **Manage R2 API Tokens → Create API Token**：
   - Permissions 选择 **Object Read & Write**
   - Specify bucket 选择你刚创建的 `readest`
   - 创建后保存 **Access Key ID**、**Secret Access Key** 以及你的 **Endpoint**（格式为 `https://<AccountID>.r2.cloudflarestorage.com`）。

#### 2. 配置 R2 跨域规则（CORS）
进入该 Bucket 的 **Settings → CORS Policy → Edit CORS policy**，粘贴以下 JSON（把 `https://你的域名.vercel.app` 换成你的实际 Vercel 地址）：

```json
[
  {
    "AllowedOrigins": [
      "https://你的域名.vercel.app"
    ],
    "AllowedMethods": [
      "GET",
      "PUT",
      "POST",
      "DELETE",
      "HEAD"
    ],
    "AllowedHeaders": [
      "*"
    ],
    "ExposeHeaders": [
      "ETag",
      "Content-Length",
      "Content-Type"
    ],
    "MaxAgeSeconds": 86400
  }
]
```

#### 3. 在「阅读器」中填写连接信息
在 iPhone 和其他设备上分别打开 **同步设置 → 云同步 → S3 Storage**，填入相同信息并连接：
- **Endpoint**：`https://<AccountID>.r2.cloudflarestorage.com`
- **Bucket**：`readest`（你的存储桶名）
- **Region**：`auto`
- **Access Key ID**：刚才生成的 Access Key ID
- **Secret Access Key**：刚才生成的 Secret Access Key

连接成功后，在同步选项中确认开启 **同步书籍**（以及进度/笔记），多台设备即可自动同步！

---

### 方案 B（国内直连方便）：坚果云 WebDAV / Nextcloud / Alist

本定制版内置了安全的 `/api/webdav-proxy` 代理，**iOS Safari 无需折腾任何 CORS 跨域配置即可直连坚果云等 HTTPS WebDAV 服务**。

#### 坚果云配置步骤
1. 登录 [坚果云网页版](https://www.jianguoyun.com/) → 右上角账号名 → **账户信息 → 安全选项 → 第三方应用管理**。
2. 点击 **添加应用**（名称填 `阅读器`），点击 **生成密码**，记下服务器地址、账号和**应用专用密码**（不要用登录密码）。
3. 在坚果云根目录新建一个文件夹（例如 `Readest`）。
4. 在「阅读器」中打开 **同步设置 → 云同步 → WebDAV**：
   - **服务器地址**：`https://dav.jianguoyun.com/dav/`
   - **用户名**：你的坚果云登录邮箱
   - **密码**：刚才生成的**应用专用密码**
   - **根目录**：`/Readest`
5. 点击连接并在各设备上填写相同配置即可。

> **体积说明**：Vercel 免费版（Hobby）的 Serverless API 单次请求体上限为 **4.5 MB**。因此通过 WebDAV 代理同步非常适合 **TXT 小说、常规 EPUB、阅读进度与笔记**；如果你的单本 EPUB/PDF 超过 **4 MB**，推荐使用 **方案 A（Cloudflare R2）**，直连上传无此限制。
