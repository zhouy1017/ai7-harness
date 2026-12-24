import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

/** 整次测试共用一个页面服务，端口由系统分配。测试里直接 `page.goto("/")`。 */
export default async function startServer() {
  const server = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    server: { host: "127.0.0.1", port: 0, hmr: false },
    logLevel: "error",
  });
  await server.listen();
  const { port } = server.httpServer!.address() as AddressInfo;
  process.env.AI7_WEB_URL = `http://127.0.0.1:${port}`;
  return () => server.close();
}
