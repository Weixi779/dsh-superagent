# Shiori 个人版

`main` 跟踪上游，`ssw/shiori` 维护个人适配。当前目标是 DSH 0.3.0-rc.4。GitHub 账号与工单目录沿用 [部署说明](006-deployment.md) 中的配置。

## 本机绑定

将 [配置示例](../examples/shiori.example.json) 复制到 Superagent 实际使用的 `stateDir/shiori.json`，替换占位值，文件权限设为 `600`。此目录中已有 `orchestrator.sqlite`。升级前先退出对应实例，并备份配置和工单数据库。请勿上传身份绑定、凭据和聊天记录。

- `ownerId` 为应用下本人的 open_id，`botId` 为机器人的 open_id，`appId` 为应用 ID。身份不匹配时停用飞书来源。文件格式错误时拒绝启动。缺少文件时沿用上游多人策略。
- `userCli` 为已用本人身份授权的飞书 CLI 绝对路径。飞书来源中的机器人 CLI 仍使用独立的 bot 严格模式。机器人需能接收私聊及群内 @、发消息和加表情。用户身份需能读取相应话题。
- `repositories` 为排查时可查阅的本地仓库路径。只读排查是提示词约定，执行器保留原有系统权限。
- `model` 供一次性初始化使用。示例使用已登录的 ChatGPT 订阅插件。省略此字段可沿用评估和执行模型。角色选择对新会话和已恢复会话均生效，保留 DSH 全局默认值。

## 初始化与升级

已有个人部署保留原状态目录和本机绑定文件。若已配置评估、执行、跨仓提示词和飞书权限，安装本分支构建包后重启即可。

新部署先配置 GitHub 和飞书来源。飞书仅允许本人发起任务，关闭群成员同步，留空机器人名单和显式群列表。配置好订阅和本机绑定后，在状态目录创建空文件 `.shiori-setup` 并重启。

插件等待飞书来源注册，再用原生设置接口保存角色模型、300 秒评估超时、跨仓排查约定、群聊回复规则、私聊和群内 @ 接收。成功后删除标记，保留操作员原有的暂停设置。若有失败，检查管理面板的运行状态，修正设置后重启。各项写入有独立的版本记录。日常调整可直接使用管理面板。订阅流空闲超时由订阅插件单独设置，可选择 2 分钟。

## 飞书验证

把机器人加入支持应用机器人的群。在已有话题里通过飞书选择器 @ 机器人，让它只总结并回复一句话。每次群聊触发都需要本人明确 @，包括已订阅的旧话题。本人私聊保留原流程。群聊依靠在线事件，不补扫群历史。

检查原消息上是否出现 OK 表情，回复是否位于原话题，以及工单是否完成。插件读取前复核发送人、机器人、群和真实 @，以用户授权读取触发消息、首帖、父消息和话题内讨论。附件仍受机器人权限限制。回复由机器人发送，对有权查看该话题的成员可见。

## 跟进上游

首次从个人 fork 克隆后，确认 `origin` 指向个人 fork。若缺少 `upstream`，添加上游地址。

```sh
git remote add upstream https://github.com/jwangkun/dsh-superagent.git
```

工作区干净时，先更新镜像分支，再把上游变更合入个人分支。

```sh
git fetch upstream --tags
git switch main
git merge --ff-only upstream/main
git push origin main
git switch ssw/shiori
git merge --no-commit --no-ff upstream/main
```

检查源码、依赖和锁文件并解决冲突。上游跟踪构建目录 `lib/`，用 Node 24 与 pnpm 11 重建该目录。

```sh
pnpm install --frozen-lockfile
pnpm check
git add -- lib
git diff --cached --stat
git diff --cached --check
```

确认冲突已解决并审查实际变更。确有待合并变更时，提交并推送 `ssw/shiori`。在独立配置里验证打包结果后再升级运行中的配置。保留旧安装包和安装前备份。
