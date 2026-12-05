/**
 * P1-A WeChat data service transport. It runs in an Electron utilityProcess.
 *
 * The handler owns all state. This file only adapts the process message port
 * to `handler.handle`, so the service starts idle and never reads the
 * environment or key-file paths.
 */
const { createHandler } = require("./handler.cjs");

const handler = createHandler();

process.parentPort.on("message", (event) => {
  const request = event && event.data !== undefined ? event.data : event;
  if (!request || typeof request.id !== "number") return;
  Promise.resolve(handler.handle(request)).then(
    (result) => process.parentPort.postMessage({ id: request.id, ...result }),
    (error) =>
      process.parentPort.postMessage({
        id: request.id,
        ok: false,
        error: {
          code: typeof error?.code === "string" ? error.code : "WECHAT_SERVICE_FAILED",
          message: String(error?.message || error),
        },
      }),
  );
});
