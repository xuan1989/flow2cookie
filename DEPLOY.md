# Docker Compose 部署说明

## 1. 快速启动

```bash
cp .env.example .env
# 建议编辑 .env，填入 ADMIN_PASSWORD、SESSION_SECRET 等配置
docker compose up -d --build
```

启动后访问 `http://服务器IP:3000`，验证管理密码后即可进入后台。

## 2. 持久化目录

- `./data`：保存账户记录、系统设置、更新日志与密码哈希（`store.json`）。
- `./profiles`：每个账户独立的 Playwright Chromium Profile 目录（相互隔离）。

## 3. 环境变量说明

| 变量 | 说明 | 默认值 |
| --- | --- | --- |
| `PORT` | 对外映射端口 | `3000` |
| `ADMIN_PASSWORD` | 管理员密码（留空则首次访问后台时在线初始化） | 空 |
| `SESSION_SECRET` | 会话签名密钥（建议设置 32 位以上随机字符串） | 启动时随机生成 |
| `HEADLESS` | 是否无头运行 Chromium | `true` |
| `ALLOW_PRIVATE_API_URL` | 是否允许推送到局域网/本机接口地址 | `false` |

## 4. 接口更新载荷规范

定时或手动续期成功后，系统会串行向 `<接口地址>/api/plugin/update-token` 发送 `POST` 请求：

```json
{
  "google_cookies": "[{\"name\":\"OSID\",\"value\":\"...\",\"domain\":\"flow.google.com\",...}]",
  "protocol_mode": "protocol",
  "login_account": "acc_002@65li.com"
}
```
