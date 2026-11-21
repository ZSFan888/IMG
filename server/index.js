import "dotenv/config";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "./app.js";

export { createApp } from "./app.js";
export { createHuggingFaceStorage } from "./huggingface.js";

const thisFile = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === thisFile) {
  const app = createApp({
    staticDir: path.resolve(path.dirname(thisFile), "..", "dist"),
  });
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || "127.0.0.1";
  const server = createServer(app);
  server.listen(port, host, () =>
    console.log("Image backend listening on " + host + ":" + port),
  );
  const shutdown = () => server.close(() => process.exit(0));
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}
