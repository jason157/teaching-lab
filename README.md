# 教学实验室 · 直线之间的位置关系（teaching-lab）

一个**零第三方依赖**的 Node.js Web 应用，用于课堂上演示「两条直线的位置关系」。教师端画板与学生端实时同步：教师画线、延长、放三角尺、标直角，学生端通过 SSE 实时看到画面并作答。

## 特性

- **零依赖**：仅用 Node.js 内置模块（`http`/`fs`/`crypto` 等），无需 `npm install`、无需构建、无需数据库。
- **直接对外**：应用自身监听 `0.0.0.0:<PORT>`，浏览器可直接访问，不依赖 nginx 等任何反向代理。
- **实时同步**：原生 SSE（`/events`）推送作品、同步、在线状态，无需额外中间件。
- **教学工具**：两条直线、任意延长、三角尺（靠近交点自动吸附对齐）、直角标记、转一转观察角、作品收集与分堆。
- **双端一致**：教师端与学生端共用画板内核 `board.js`。

## 页面

| 页面 | 路径 | 说明 |
| --- | --- | --- |
| 首页 | `/` | 入口 |
| 教师端 | `/teacher` | 画板主控（默认免密码，可配置密码保护） |
| 学生端 | `/student` | 学生画板，二维码指向此地址 |

## 环境要求

- Linux 服务器（推荐 Ubuntu 20.04+ 或其它带 systemd 的发行版）
- Node.js 18+
- 具备 `sudo` 权限的部署用户

## 快速开始

```bash
# 1. 解压部署包到目标目录（示例 /opt/teaching-lab）
sudo mkdir -p /opt/teaching-lab
sudo tar xzf teaching-lab-v2.1-deploy.tar.gz --strip-components=1 -C /opt/teaching-lab
sudo chown -R <用户>:<用户> /opt/teaching-lab

# 2. 直接前台运行（先体验，端口 8080）
cd /opt/teaching-lab
PORT=8080 node server.js
# 浏览器访问 http://<服务器IP>:8080/
```

生产环境建议用 systemd 托管（本仓库已提供 `teaching-lab.service` 模板），并配置开机自启与防火墙放行端口。

## 仓库文件

| 文件 | 说明 |
| --- | --- |
| `teaching-lab-v2.1-deploy.tar.gz` | **部署包**：`cloudrun-teaching/` 源码 + `teaching-lab.service` 模板 |
| `teaching-lab-v2.1-full.zip` | **完整包**：部署包内容 + 部署手册 + 版本信息 |
| `部署指导手册.md` | 完整部署指南：环境要求、首次部署、配置、更新/回滚、验证、FAQ，开头附**给 AI 的部署提示词** |
| `VERSION.md` | 版本信息、变更记录、文件 SHA256 清单 |
| `teaching-lab.service` | systemd 服务单元模板（含占位符，部署时替换） |
| `cloudrun-teaching/` | 项目源码目录（与部署包内一致，便于直接查看） |

## 部署

完整的部署步骤、环境变量说明、验证清单与常见问题，请参阅 **[部署指导手册.md](部署指导手册.md)**。

手册开头提供了一段**给 AI 的部署提示词**：把它连同本仓库一起交给 AI，即可让 AI 依据手册自动完成部署。

## 配置要点

通过环境变量配置（在 systemd 服务的 `[Service]` 段设置）：

| 变量 | 说明 |
| --- | --- |
| `PORT` | 对外监听端口，默认 `3000` |
| `TEACHER_PASSWORD` | 教师端密码；不设置 = 免密码进入 |
| `STUDENT_URL` | 学生二维码完整链接（优先级最高） |
| `PUBLIC_BASE_URL` | 对外基址，用于二维码回退 |
| `TRUST_PROXY` | 前面另有代理时设 `1`，否则 `0` |
| `COOKIE_SECURE` | 全站 HTTPS 时设 `1`，否则 `0` |

## 注意

- 作品、在线学生、会话等状态存于内存，**重启服务会清空**，属正常行为。
- 本应用不需要 nginx；如果访问不通，请优先检查服务器安全组 / 防火墙是否放行对外端口。
