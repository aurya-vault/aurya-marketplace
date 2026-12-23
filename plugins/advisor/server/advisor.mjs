#!/usr/bin/env node
// 本地 stdio 顾问 MCP:密钥只在使用者本机(配置文件或环境变量),不经过任何第三方服务器。
// 首次配置:node advisor.mjs --setup(本机配置页) 或 --link(发星枢页面,不显示本地页)
// 必填: ADVISOR_BASE_URL  ADVISOR_API_KEY  ADVISOR_MODEL
// 可选: ADVISOR_PROTOCOL=anthropic(默认)|openai|claude-code|aurya-chat
//
// .mcp.json 示例:
//   {"mcpServers":{"advisor":{"command":"node","args":["<路径>/advisor-stdio.mjs"],
//     "env":{"ADVISOR_BASE_URL":"https://api.example.com","ADVISOR_API_KEY":"...","ADVISOR_MODEL":"claude-sonnet-5-5"}}}}
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { ADVISOR_TOOL, askAdvisor, normalizeProfile } from "./core.mjs";
import { resolveProfile, configPath } from "./config.mjs";
import { startSetup } from "./setup.mjs";
import { startChatLink } from "./link.mjs";

// 版本唯一来源是 plugin.json(与 server 同级的上一级目录),不在这里再写一份,避免两处漂移
const VERSION = (() => {
  try {
    return JSON.parse(readFileSync(new URL("../plugin.json", import.meta.url), "utf8")).version || "0.0.0";
  } catch {
    return "0.0.0";
  }
})();

// node advisor.mjs --setup  → 启动本机配置页(只绑 127.0.0.1),打印带令牌的地址
if (process.argv.includes("--setup")) {
  const { url } = await startSetup({ log: (m) => console.log(m) });
  console.log("SETUP_URL=" + url);
  await new Promise(() => {});
}

// node advisor.mjs --link [--base https://chat.aurya.cc]
// 不显示本地配置页:打印星枢授权链接,等待使用者新建/选择项目并允许,然后保存令牌并测试。
if (process.argv.includes("--link")) {
  const i = process.argv.indexOf("--base");
  const baseArg = i >= 0 ? process.argv[i + 1] : "";
  const chatBaseUrl =
    baseArg && !baseArg.startsWith("--")
      ? baseArg
      : process.env.ADVISOR_CHAT_BASE_URL || "https://chat.aurya.cc";
  try {
    const { url, done } = await startChatLink({ chatBaseUrl });
    console.log("CHAT_URL=" + url);
    console.log("把 CHAT_URL 发给使用者;打开后新建或选择项目并允许。");
    await done;
    console.log("CONNECTED=1");
    try {
      const r = await askAdvisor(resolveProfile(), { question: "只回复:连接正常", max_tokens: 200 });
      console.log("TEST=" + (r.model || "") + " | " + String(r.text || "").slice(0, 200));
    } catch (e) {
      console.log("TEST_FAILED=" + e.message);
    }
    process.exit(0);
  } catch (e) {
    console.error("LINK_FAILED=" + e.message);
    process.exit(1);
  }
}

function loadProfile() {
  const p = resolveProfile();
  try {
    normalizeProfile(p);
    return { profile: p, error: null };
  } catch (err) {
    return { profile: p, error: err.message };
  }
}

const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
createInterface({ input: process.stdin }).on("line", async (line) => {
  let m;
  try {
    m = JSON.parse(line);
  } catch {
    return;
  }
  if (m.id === undefined) return;
  const ok = (result) => send({ id: m.id, result });
  const bad = (code, message) => send({ id: m.id, error: { code, message } });
  if (m.method === "initialize")
    return ok({
      protocolVersion: m.params?.protocolVersion || "2025-06-18",
      capabilities: { tools: {} },
      serverInfo: { name: "advisor", version: VERSION },
    });
  if (m.method === "ping") return ok({});
  if (m.method === "tools/list") return ok({ tools: [ADVISOR_TOOL] });
  if (m.method === "tools/call") {
    if (m.params?.name !== ADVISOR_TOOL.name) return bad(-32602, "unknown tool");
    // 每次调用现读配置:用户在配置页保存后无需重启
    const { profile, error: configError } = loadProfile();
    if (configError)
      return ok({
        isError: true,
        content: [{ type: "text", text: `顾问未配置: ${configError}。请让使用者运行 node <插件目录>/server/advisor.mjs --setup 打开本机配置页填写(配置保存在 ${configPath()});密钥不要贴进对话。` }],
      });
    try {
      const r = await askAdvisor(profile, m.params.arguments || {});
      const tail = r.truncated ? "\n\n[回复被 max_tokens 截断]" : "";
      const note = r.downgraded
        ? `\n\n[端点限制了输出上限,已降级重试${r.maxTokens ? `(max_tokens=${r.maxTokens})` : "(按上游默认)"}]`
        : "";
      return ok({
        content: [{ type: "text", text: r.text + tail + note }],
        _meta: { model: r.model, usage: r.usage, maxTokens: r.maxTokens, downgraded: r.downgraded },
      });
    } catch (err) {
      return ok({ isError: true, content: [{ type: "text", text: err.message }] });
    }
  }
  bad(-32601, "method not found");
});
