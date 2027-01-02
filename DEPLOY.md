# Docker Compose 部署说明

## 1. 快速启动

```bash
cp .env.example .env
# 建议编辑 .env，填入 ADMIN_PASSWORD、SESSION_SECRET、NOVNC_PASSWORD 等配置
docker compose up -d --build
```

启动后访问 `http://服务器IP:3000`，验证管理密码后即可进入后台。

## 2. 使用 noVNC 在容器内登录 Google / Flow（推荐）

容器默认启用了 `Xvfb` 虚拟显示器、`fluxbox` 和 `noVNC`（端口 `6080`，默认绑定 `127.0.0.1` 更安全）：

1. 如需通过公网访问 noVNC，请在 `.env` 设置强密码 `NOVNC_PASSWORD` 并将 `NOVNC_BIND=0.0.0.0`（或使用 SSH 端口转发 `ssh -L 6080:127.0.0.1:6080 user@server`）。
2. 在后台「账户管理」中新增账户（建议先填写该账号固定的专属代理地址）。
3. 点击账户右侧的 **「打开独立 Profile 登录」** 图标按钮。
4. 浏览器打开 `http://127.0.0.1:6080/vnc.html`（或服务器 IP）并连接，在 Chromium 中完成 Google 与 `flow.google.com/projects` 登录。
5. 返回管理后台顶部横幅，点击 **「完成登录并提取 Cookie」**。

> 这样 `accounts.google.com` 的完整登录态、`localStorage` 和设备状态都会持久化保存在 `./profiles/<profileId>` 中；而推送给 `/api/plugin/update-token` 接口的载荷仅保留 `flow.google.com` 与 `.google.com` 的去重 Cookie。

## 3. 持久化目录

- `./data`：保存账户记录、系统设置、更新日志与密码哈希（`store.json`）。
- `./data/screenshots`：自动保存最近 30 张续期失败诊断截图（可在日志详情中查看）。
- `./profiles`：每个账户独立的 Playwright Chromium Profile 目录（相互隔离）。

## 4. 环境变量说明

| 变量 | 说明 | 默认值 |
| --- | --- | --- |
| `PORT` | Web 管理端端口 | `3000` |
| `ENABLE_NOVNC` | 是否启动 Xvfb + noVNC | `true` |
| `NOVNC_BIND` | noVNC 绑定地址 | `127.0.0.1` |
| `NOVNC_PORT` | noVNC 对外端口 | `6080` |
| `NOVNC_PASSWORD` | noVNC 连接密码（公网映射时务必设置） | 空 |
| `ADMIN_PASSWORD` | 管理员密码（留空则首次访问后台时在线初始化） | 空 |
| `SESSION_SECRET` | 会话签名密钥（建议设置 32 位以上随机字符串） | 启动时随机生成 |
| `HEADLESS` | 是否无头运行 Chromium（搭配 Xvfb 建议 `false`） | `false` |
| `ALLOW_PRIVATE_API_URL` | 是否允许推送到局域网/本机接口地址 | `false` |

## 5. 失败保护机制

当某账户在续期中出现登录态失效、Cookie 不完整、接口推送失败或运行超时等错误时，系统会：
- 保留原有的本地有效 Cookie 不被覆盖；
- 保存诊断截图、`finalUrl` 与 `collectedNames` 到「日志管理」；
- **自动关闭该账户的「是否启用」自动续期开关**，避免无效重复请求触发风控。
