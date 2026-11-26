# 教学应用 CloudBase CloudRun 部署说明

## 部署信息

| 项 | 值 |
| --- | --- |
| 环境 | `faint-lizard-d1gbbwocx2a5d46ed`（别名 faint-lizard，ap-shanghai） |
| 服务名 | `teaching-lab-v2` |
| 类型 | 容器型 CloudRun（源码构建） |
| 公网地址 | https://teaching-lab-v2-349987-13-1256307454.sh.run.tcloudbase.com |
| 教师端 | 公网地址 + `/teacher`，**当前未启用密码保护（免登录直接进入）** |
| 学生端 | 公网地址 + `/student`（二维码由教师端生成，已注入公网域名） |
| 规格 | Cpu 0.5 / Mem 1 / MinNum 1 / MaxNum 1 / Port 3000 |
| 公网访问 | PUBLIC，无需 sharecode |

## 关键配置说明

- **端口写死 3000**：`server.js` 中 `const PORT = 3000;`。CloudRun 就绪探针固定检查 3000，若用 `process.env.PORT` 会因平台注入端口与探针不一致导致 `connection refused`、版本卡在 creating 无法发布。
- **环境变量**（EnvParams）：
  - `TEACHER_PASSWORD`：教师端密码保护**开关**。留空 / 不设置 = 关闭密码保护，教师端直接进入（当前配置）；设为任意非空字符串 = 开启保护，用该值作为密码。随时可改环境变量并重新部署切换。
  - `PUBLIC_BASE_URL` / `STUDENT_URL` = 公网域名（用于学生二维码）
- **容器镜像**：Dockerfile 基于 `node:18-alpine`，零第三方依赖（仅 Node 内置模块）。

## 画板功能（2026-11-20 更新）

画板内核 `public/assets/board.js`，教师端与学生端共用：

- **画笔 / 拖动模式**：右上角「画笔/✏️」按钮切换。拖动模式下视图可平移到画板外，把远处视野外相交的直线拖进来看；与「上色模式」互斥。
- **上色模式**：右上角「🎨上色」按钮切换。**按住画板拖动，划过的背景格子连续上色**（Bresenham 补格，快速拖动不跳格）。颜色固定蓝色 `#3b82f6` + 黑色边框，画在网格之上；整次拖拽只压一次撤销栈。色块记录在 `colorCells`（Map：`"gx,gy" -> "#3b82f6"`），随作品提交与同步（`server.js` 白名单 + `sanitizeWork` 全链路贯通），清除/撤销/载入均同步处理。
- **分类状态保留**：`toggleMode()` 在 lines ⇄ groups 切换时不再清空任何一方，直线现场与分堆结果各自常驻，切回即恢复。
- **直线画完即锁定**：pointer 交互移除了 end / line 拖动分支，画好的直线不再能被拖动或改端点（延长/三角尺/直角标记仍可用）。
- **教师端密码开关**：`TEACHER_PASSWORD` 为空则免登录（`teacher.js` 跳过密码门、隐藏退出按钮），非空则恢复原密码登录流程；`/api/session` 返回 `passwordEnabled` 供前端判定。

## 注意事项

- 作品与在线状态存内存，重启/缩容会清空；当前 MinNum=1 保持常驻避免冷启动。
- MaxNum=1：内存态单实例，不可扩容为多实例（否则状态不一致）。
- 学生身份判定用 localStorage 设备 ID（非 IP），新/老学生按 1 小时阈值判定。

## 重新部署

```bash
cd /workspace
npx mcporter call cloudbase.manageCloudRun action=deploy \
  serverName=teaching-lab-v2 \
  targetPath=/workspace/cloudrun-teaching \
  'serverConfig={"OpenAccessTypes":["PUBLIC"],"Cpu":0.5,"Mem":1,"MinNum":1,"MaxNum":1,"Port":3000,"EnvParams":"{\"TEACHER_PASSWORD\":\"\",\"NODE_ENV\":\"production\",\"PUBLIC_BASE_URL\":\"https://teaching-lab-v2-349987-13-1256307454.sh.run.tcloudbase.com\",\"STUDENT_URL\":\"https://teaching-lab-v2-349987-13-1256307454.sh.run.tcloudbase.com/student\"}"}'
```

> 需要恢复密码保护时，把 `TEACHER_PASSWORD` 改成你想要的密码再执行上面的部署命令即可。
