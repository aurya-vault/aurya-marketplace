# 顾问插件 · 安装与配置(给 AI 读)

你(AI)正在帮使用者安装这个插件。按下面做,**不要让使用者把密钥贴进对话**。

## 1. 检查是否已配置
配置文件:Windows `%APPDATA%\advisor\advisor.json`,其他系统 `~/.config/advisor/advisor.json`(可用环境变量 `ADVISOR_CONFIG` 改路径)。
只检查文件是否存在，不要打印或读取配置内容。若已存在，征得使用者同意后跳到第 5 步。

## 2. 推荐:星枢项目(--link)

不打开本地配置页,直接给使用者一个星枢页面:

1. 运行 `node <插件目录>/server/advisor.mjs --link`(保持运行)。
2. 把打印的 `CHAT_URL=...` 原样发给使用者。
3. 使用者在星枢页面登录极光,然后**新建一个顾问项目**或**选一个已有项目**,点「允许」。
4. 命令自动换票并保存配置,打印 `CONNECTED=1` 与一次连接测试结果。

本机只保存一个可吊销的接入令牌,不保存上游模型密钥。不要让使用者手工复制 token。

## 3. 可选:自带端点(--setup)

使用者想用自己的模型端点(anthropic/openai/claude-code)时:

1. 运行 `node <插件目录>/server/advisor.mjs --setup`(保持运行)。
2. 它会打印一个带令牌的本机地址(`http://127.0.0.1:…/?t=…`)。能打开浏览器就打开,否则把地址发给使用者。
3. 在页面里填 **端点、模型名、API 密钥**,需要时再填 **附加请求头(JSON)**;点「保存并测试连接」。密钥只在页面输入,不要发给你。
4. `claude-code` 模式经本机真 Claude Code 子进程发请求(只用于只认 Claude Code 的端点,需已安装 `claude`,每次约 3–5 秒);还可选工具范围 `blind`(只对话)、`read`(只读取证)与取证目录。
5. 看到"连接成功"后,结束 `--setup` 进程。

## 4. 注册 MCP

> 通过 Codex 或 Claude Code 插件市场安装时,MCP 由客户端加载,跳过这一步;仍按上面的方式完成配置。

把 `mcp.json` 里的 `advisor` 服务加进使用者的客户端(Claude Code:`claude mcp add advisor -- node <插件目录>/server/advisor.mjs`)。`mcp.json` 的 `env` 留空即可,配置从上面的文件读取。

## 5. 验证

确认使用者同意向已配置服务发送测试请求后，调用 `ask_advisor`,question 填「只回复:连接正常」。返回正常即完成;提示"顾问未配置"则回到第 2 或第 3 步。
