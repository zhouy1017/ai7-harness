import type { AddressInfo, Socket } from "node:net";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

/** 整次测试共用一个页面服务，端口由系统分配。测试里直接 `page.goto("/")`。 */
export default async function startServer() {
  const server = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    server: { host: "127.0.0.1", port: 0, hmr: false },
    logLevel: "error",
  });
  // 一条用例一套新连接，关掉以后端口还要占两分钟；几个工作区同时跑，Windows 上的临时端口会用光，
  // 页面打不开。浏览器那头说完了就立刻断干净，端口马上能再用。
  server.httpServer!.on("connection", (socket: Socket) => {
    socket.prependListener("end", () => socket.resetAndDestroy());
  });
  await server.listen();
  const { port } = server.httpServer!.address() as AddressInfo;
  process.env.AI7_WEB_URL = `http://127.0.0.1:${port}`;
  return () => server.close();
}
