# Flowday 数据备份与恢复说明

## 在线数据库

生产数据存储在 Vercel Postgres（Neon，region `iad1`）。Neon 提供托管高可用与平台级恢复能力；关键发布前应同时保留一份逻辑备份。

## 手动逻辑备份

在已执行 `vercel env pull .env.local` 的本机运行：

```bash
./scripts/backup.sh
```

脚本使用 `pg_dump --no-owner --no-privileges` 导出整个数据库并 gzip 压缩到 `backups/flowday-<UTC时间>.sql.gz`，同时生成 SHA-256 校验文件。`backups/` 已被 Git 忽略，不要把备份或连接串提交到仓库。

恢复到空数据库：

```bash
gunzip -c backups/flowday-<时间>.sql.gz | psql "$DATABASE_URL"
```

恢复前应先创建新的 Neon 分支或独立数据库验证，避免直接覆盖生产。

## 应用层全量导出

登录后可在“数据 → 回收站 / 审计 / 云端备份”下载 `flowday-full` JSON，包含项目、任务（含项目关联）、Markdown/清单、工时、每日计划/日报、周报/月报、保存视图、Issue/PR/部署/Check 关联元数据、附件元数据、收件箱、提醒、通知与指标快照。JSON 导入在单事务中完成，并为同一账号确定性重映射项目、任务和周期报告 ID，报告中的任务深链与 `generated_data.projectIds` 会同步重写；替换模式需要显式确认。导入会恢复任务的删除/归档状态、提醒与通知历史；已删除附件的元数据会跳过。

以下数据属于设备本地配置或安全/幂等状态，默认不进入 JSON 导出：通知渠道的加密 Webhook/Secret 配置（`notification_settings`）、离线捕获幂等记录（`capture_requests`）、整包替换导入生成的旧 ID 退役表（`retired_task_ids`）和浏览器 `localStorage` 队列/冲突快照。通知配置应在新设备重新填写；幂等与退役记录用于防止重试或旧客户端复活数据，不用于长期业务恢复。

附件二进制存储在私有 Vercel Blob store `flowday-attachments`，数据库仅保存对象键、URL 和元数据。JSON 恢复的是同一 Blob store 中的对象引用，不复制二进制；跨 Blob store 迁移或对象已被清理时，需要另行复制 Blob 对象。必要时使用 Vercel Blob 的保留/复制能力另行备份对象。

## 保留策略建议

- 每日逻辑备份保留 14 天；每月备份保留 12 个月。
- Neon 分支/PITR 的保留窗口以当前 Vercel/Neon 套餐为准；发布高风险迁移前手动创建分支。
- 备份应加密复制到对象存储或密码管理器保护的位置；备份包含个人工作数据，不得公开。
- 回收站任务保留至用户永久删除或账号删除；账号删除通过数据中心危险区二次确认执行，用户行级联清理其核心数据，审计动作保留无用户外键的记录。
- `webhook_events` 中验签失败的请求保留 7 天（仅保存 IP 哈希、User-Agent、载荷摘要/哈希，不保存完整原文）；验签通过的交付记录保留 90 天。清理由每日日报 Cron 顺带执行。
