import { createServer } from "node:http";
import next from "next";

const dev = process.env["NODE_ENV"] !== "production";
const hostname = process.env["HOSTNAME"]?.trim() || "localhost";
const parsedPort = Number.parseInt(process.env["PORT"] ?? "3000", 10);
const port = Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : 3000;

async function bootstrap() {
  const app = next({ dev, hostname, port });
  await app.prepare();

  const handle = app.getRequestHandler();
  // Import after app.prepare() so Next.js loads .env* before Prisma initializes.
  const { initIO } = await import("./src/lib/realtime");

  const httpServer = createServer((req, res) => {
    void handle(req, res).catch((error: unknown) => {
      console.error("[server] Unhandled request error:", error);
      if (!res.headersSent) {
        res.statusCode = 500;
        res.setHeader("Content-Type", "text/plain; charset=utf-8");
        res.end("Internal Server Error");
      } else if (!res.writableEnded) {
        res.end();
      }
    });
  });

  // In development, forward non-Socket.IO WebSocket upgrades (e.g., Next.js HMR) to Next.
  if (dev) {
    const upgradeHandler = app.getUpgradeHandler();
    httpServer.on("upgrade", (req, socket, head) => {
      if (req.url?.startsWith("/api/socketio")) {
        return;
      }
      void upgradeHandler(req, socket, head).catch((error: unknown) => {
        console.error("[server] Upgrade handler error:", error);
        socket.destroy();
      });
    });
  }

  // Eagerly attach Socket.IO before listening so realtime works before any /api/socket call.
  const io = initIO(httpServer);

  const bindHost = process.env["HOSTNAME"]?.trim() || undefined;
  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    if (bindHost) {
      httpServer.listen(port, bindHost, () => {
        httpServer.off("error", reject);
        resolve();
      });
    } else {
      httpServer.listen(port, () => {
        httpServer.off("error", reject);
        resolve();
      });
    }
  });

  console.info(
    `[server] Ready on http://${hostname}:${port} (${dev ? "development" : "production"}) with eager Socket.IO at /api/socketio`,
  );

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.info(`[server] Received ${signal}, closing HTTP & Socket.IO server...`);
    io.close(() => {
      httpServer.close(() => {
        void app.close().finally(() => {
          process.exit(0);
        });
      });
    });
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

void bootstrap().catch((error: unknown) => {
  console.error("[server] Fatal startup error:", error);
  process.exit(1);
});
