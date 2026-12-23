# advisor

一个 plugin(Agent Plugins 1.0.0 目录格式):一个 skill(什么时候问)+ 一个 stdio MCP(怎么问)。零依赖,Node ≥ 18。

## 目录布局

- 主清单 `plugin.json` + `mcp.json`:Agent Plugins 1.0.0 目录格式,其他标准客户端使用
- `.claude-plugin/plugin.json` + `.mcp.json`:Claude Code 原生格式;通过插件市场安装时,skill 与 MCP 由客户端自动加载,不需要手工 `claude mcp add`
- 插件清单和 `package.json` 的 `version` 必须一致（仓库根 `pnpm bundle` 校验）

## 配置(在你自己的客户端里)

优先使用 `node server/advisor.mjs --setup` 在本机配置，或在客户端里覆盖同名环境变量。不要修改包里的清单：

| 变量 | 说明 |
|---|---|
| `ADVISOR_BASE_URL` | 顾问端点,如 `https://api.anthropic.com` |
| `ADVISOR_API_KEY` | 本机保存，请求时发给你指定的端点 |
| `ADVISOR_MODEL` | 顾问模型名 |
| `ADVISOR_PROTOCOL` | `anthropic`(默认)、`openai`、`claude-code`(经本机 `claude` CLI 子进程发请求,用于只放行 Claude Code 客户端的端点;约 3–5 秒/次,需已安装 `claude`),或 `aurya-chat`(用星枢项目当顾问;本机只存一个可吊销的接入令牌) |
| `ADVISOR_HEADERS` | 可选,附加请求头 JSON,如 `{"x-gateway":"..."}`;不允许覆盖 host/content-length 等传输层头 |
| `ADVISOR_CC_MODE` | 仅 `claude-code`：`blind`(默认，只对话)、`read`(Read/Grep/Glob，只读取证) |
| `ADVISOR_CC_DIR` | 仅 `claude-code` 的 `read`：取证目录，留空 = 当前项目目录；以 `--add-dir` 加入，不加载该目录的 CLAUDE.md |
| `ADVISOR_CHAT_BASE_URL` | 仅 `aurya-chat`:星枢地址,默认 `https://chat.aurya.cc` |
| `ADVISOR_CHAT_REFRESH_TOKEN` | 仅 `aurya-chat`:登录星枢后由配置页写入;不要手工粘贴 |
| `ADVISOR_SYSTEM` | 可选,自定义系统提示 |

不要把填了密钥的 `mcp.json` 提交进仓库。

`claude-code` 协议不伪造客户端:它启动本机真实的 Claude Code 子进程,把问题经 `-p` 传入、默认 `--tools ""` 关掉全部工具、独立配置目录与工作目录,再把结果转回 `ask_advisor`。基础地址填上游地址(不要带 `/v1`)。

`aurya-chat` 协议把「顾问模型」放在星枢里:运行 `node server/advisor.mjs --link`,把打印的 `CHAT_URL` 发给使用者;
浏览器用极光账号登录一次,在星枢页面**新建一个顾问项目**或**选一个已有项目**并允许;
星枢按该项目的模型、系统提示词、提示词列表和工具跑一次与聊天相同的引擎,再把最终文本返回。
本机只保存一个可吊销的 refresh token,不保存任何上游模型密钥。换模型/改提示词只在星枢里改。
同机开多个会话时共用一个配置:令牌刷新由跨进程锁串行执行,最新 access 缓存在本地会话文件里,新进程直接复用,不会拿过期 refresh 互相踩。
长回答走 SSE:插件请求 `text/event-stream`,服务端每 15 秒发保活帧,反代的读超时不会再掐断;
旧版服务端不认识这个 Accept,仍按一次性 JSON 返回,插件自动兼容。

## 隐私与许可

问题和提供的上下文将发往你配置的服务。仅向可信端点提交已脱敏的内容，第三方模型可能收费。只读模式可读取文件，请谨慎选择工作目录。旧 `full` 模式现会退回只对话。不要公开配置文件或本机配置页链接。

本插件使用 [MIT 许可证](LICENSE)。极光托管服务和品牌标识不包含在本插件授权内。
