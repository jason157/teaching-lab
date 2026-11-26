# 版本信息

## 当前版本

| 项 | 值 |
| --- | --- |
| 版本号 | **v2.1** |
| 功能截止日期 | 2026-11-22 |
| 打包日期 | 2026-11-27 |
| 项目 | 直线之间的位置关系 · 实验室（teaching-lab） |
| 运行方式 | Node.js 直接对外监听（零第三方依赖，无需反向代理） |

> 本文件不含任何特定部署环境信息，适用于任意环境安装。

## 变更记录

| 日期 | 内容 |
| --- | --- |
| 2026-11-20 | 首次发布：`server.js` 端口改为可由 `PORT` 环境变量覆盖，默认监听 `0.0.0.0`；教师端支持密码保护。 |
| 2026-11-20 21:25 | 关闭教师端密码保护（移除 `TEACHER_PASSWORD`，免登录进入）。 |
| 2026-11-20 21:32 | 修复"仍弹密码框"：静态资源缓存策略由 `max-age=60` 改为 `no-cache`，避免浏览器缓存旧版脚本。 |
| 2026-11-20 21:37 | 消除免密码时密码框闪烁：`/teacher` 改由服务端按配置渲染首屏，免密时直接输出不带 `on` 的密码门。 |
| 2026-11-22 14:00 | 修复"画线保存后作品不进收集框"：服务端渲染时误删退出按钮节点导致 JS 中断 → 保存无 token 返回 403；改为保留元素仅隐藏，并加空值保护。 |
| 2026-11-22 15:00 | 功能优化①：转一转进入默认 20°，每次打开重置。②：分类进入作品→延长→回分堆，缩略图体现延长（修复延长裁剪算法与固定取景）。 |
| 2026-11-22 16:10 | 功能优化：三角尺靠近两线交点自动吸附——直角顶点与交点重合，一条直角边与直线重合，直观对比夹角与直角。 |

## 文件 SHA256 清单

> 以下为本包 `cloudrun-teaching/` 内文件哈希。

```
e955b6b9c950d838698ec2ef09610dbbcf88526a6f3b4457f5b817952ea4c957  DEPLOY.md
0e47a8082351faca38429d010b8a9f6035064aa2c1abd75360b8da0914dffc8b  Dockerfile
b646f320e7a5c64e5d71b178fdc3d65e4e05e89785a6a024e4b1180a43e98b26  cloudbaserc.json
bfae7d0b37209834bc96c672f8d4d6e1b75b7f113cae712b11764c025d5cf816  package-lock.json
6d3aeb17f0222924a9196a713449d9b06e3bc09124f4c1b2131071986d68e4f2  server.js
7cfebd75c4e64bb6f33a65c31af8e6385da0752b28aacbb7d534356a6997cf27  public/index.html
3c210d78589d7c96cb17cecd8831e396535b9b0234071b0f7061c689129a6e38  public/teacher.html
2be5751d27b43d339edf228477f8fa5d2560143ef2aaf6eab233d36a8607f65b  public/student.html
ec05f9f99ed910335c53a1aa159c5777f74061beeb9460f46b9b05bd6c3cec3b  public/assets/app.css
e158c9bd3cec3741f4fa6b4bad9fe764ed44a2f0244e50dbbf0403e9c9e27933  public/assets/board.js
6a88a7a3924b1e196bd1eb6f22279e02ae9d679ceeb2ab2127a289e2df37f37b  public/assets/groups.js
f99850d9386a14b545a4c54bb98b578f8d3ffa61999987912b5f14895f300d76  public/assets/net.js
da44f7afb929a6f5da362e2e2660753db0fc401c41a0df2f24b5b16cceed01ae  public/assets/qr.js
69b0b3fb6fc0bb8cfa5a2acef2faaa0581b3ad81eb69e4e1dfbfc182862584b7  public/assets/rotate.css
ac3d9b394c86e3b544ef9fc5860f6c881527f0cbf872a143fa675d4ef2929310  public/assets/rotate.js
fd8c0c3bf3b7a942910db080d04e16b67eb9fd5ea39c80c18f53e52219c03381  public/assets/student.js
99f1d50a8f869e92a3b77c7e74cceb2d00db46019466c007f141220caf31e8fd  public/assets/teacher.js
4f8055e0d49af38dd5aaf674118d827e62e8fc0dd0bb92375da007ec4216f6c3  public/assets/thumb.js
e20a9747c0e85a2525ddb127033f6cc58387ca41dbf93d341ef40b1a5cfde3f0  public/assets/tools.js
0d6e067414ae48b75671554de33322ff6fef64b05ef81c6946a601b0f42a9cd0  public/assets/ui.js
8b18d406b8e9f8cabd5ee1074f94fd5dc0ddcc27d9f73f3cc72b7c94fcfad2e5  public/assets/works.js
```

## 校验方法

```bash
# 本机解压包后
cd cloudrun-teaching && find . -type f -exec sha256sum {} \; | sort -k2

# 服务器（部署目录）
cd <部署目录> && find . -type f -exec sha256sum {} \; | sort -k2
```

两份输出中 `cloudrun-teaching/` 下的文件应完全一致。
