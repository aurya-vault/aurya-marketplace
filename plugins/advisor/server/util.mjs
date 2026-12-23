// 共用小工具:请求头规范化。core 与 chat 传输共用,避免 core ↔ chat 循环依赖。
const HEADER_NAME = /^[A-Za-z0-9-]+$/;
const FORBIDDEN_HEADERS = new Set(["host", "content-length", "connection", "transfer-encoding", "upgrade"]);

/** 把对象或 JSON 字符串规范化成请求头;非法即抛错。 */
export function normalizeHeaders(input) {
  if (input == null || input === "") return undefined;
  let v = input;
  if (typeof v === "string") {
    try {
      v = JSON.parse(v);
    } catch {
      throw new Error("headers 需为 JSON 对象");
    }
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("headers 需为 JSON 对象");
  const out = {};
  for (const [k, val] of Object.entries(v)) {
    const name = String(k).trim();
    if (!HEADER_NAME.test(name)) throw new Error(`header 名不合法: ${name}`);
    if (FORBIDDEN_HEADERS.has(name.toLowerCase())) throw new Error(`不允许覆盖传输层头: ${name}`);
    const value = String(val ?? "").trim();
    if (/[\r\n]/.test(value)) throw new Error(`header 值不能含换行: ${name}`);
    if (value) out[name] = value;
  }
  return Object.keys(out).length ? out : undefined;
}
