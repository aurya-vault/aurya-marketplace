// 跨进程文件锁:同机多个 Claude 会话各起一个 MCP 进程,刷新令牌必须串行,
// 否则后到的一次会拿着刚被轮换掉的 refresh 去换票(被服务端判成泄露)。
// 加锁用 O_EXCL 独占建文件;持锁进程崩溃留下的锁按 mtime 过期。
import { closeSync, mkdirSync, openSync, statSync, unlinkSync, writeSync } from "node:fs";
import { dirname } from "node:path";

const DEFAULT_WAIT_MS = 20_000;
const DEFAULT_STALE_MS = 60_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 返回 release();拿不到锁会抛错(等待超时)。 */
export async function acquireFileLock(file, { waitMs = DEFAULT_WAIT_MS, staleMs = DEFAULT_STALE_MS } = {}) {
  mkdirSync(dirname(file), { recursive: true });
  const started = Date.now();
  for (;;) {
    try {
      const fd = openSync(file, "wx", 0o600);
      try {
        writeSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }));
      } catch {
        /* 写不进锁内容不影响互斥 */
      }
      return () => {
        try {
          closeSync(fd);
        } catch {
          /* 已关闭 */
        }
        try {
          unlinkSync(file);
        } catch {
          /* 已被清理 */
        }
      };
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
      let stale = false;
      try {
        stale = Date.now() - statSync(file).mtimeMs > staleMs;
      } catch {
        /* 刚被别的进程释放,立即重试 */
      }
      if (stale) {
        try {
          unlinkSync(file);
        } catch {
          /* 别的进程先清了 */
        }
        continue;
      }
      if (Date.now() - started > waitMs) {
        throw new Error("等待其他会话刷新星枢令牌超时,请稍后重试");
      }
      await sleep(80 + Math.random() * 120);
    }
  }
}
