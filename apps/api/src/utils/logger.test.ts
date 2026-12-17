import { describe, it, expect, mock } from "bun:test";
import { Writable } from "node:stream";
import { Hono } from "hono";
import winston from "winston";
import { createLogger } from "@/utils/logger";
import { requestLogger, type HttpLogger } from "@/middlewares/logger.middleware";

function captureLoggerOutput(log: winston.Logger): string[] {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      lines.push(chunk.toString().trim());
      callback();
    },
  });
  log.clear();
  log.add(new winston.transports.Stream({ stream }));
  return lines;
}

describe("Winston Logger & Request Middleware", () => {
  it("formats logs as human-readable text in development", () => {
    const devLogger = createLogger("development");
    const lines = captureLoggerOutput(devLogger);

    devLogger.info("Server started", { port: 5000 });

    expect(lines).toHaveLength(1);
    const line = lines[0]!;
    expect(line).toContain("Server started");
    expect(line).toContain('"port":5000');
    expect(() => JSON.parse(line)).toThrow();
  });

  it("formats logs as structured JSON in production", () => {
    const prodLogger = createLogger("production");
    const lines = captureLoggerOutput(prodLogger);

    prodLogger.info("Request completed", { method: "GET", status: 200 });

    expect(lines).toHaveLength(1);
    const parsed = JSON.parse(lines[0]!);
    expect(parsed.level).toBe("info");
    expect(parsed.message).toBe("Request completed");
    expect(parsed.method).toBe("GET");
    expect(parsed.status).toBe(200);
    expect(parsed.timestamp).toBeDefined();
  });

  it("logs HTTP requests through Hono requestLogger middleware", async () => {
    const infoMock = mock(() => {});
    const warnMock = mock(() => {});
    const errorMock = mock(() => {});
    const stubLogger: HttpLogger = {
      info: infoMock,
      warn: warnMock,
      error: errorMock,
    };

    const app = new Hono();
    app.use("*", requestLogger(stubLogger));
    app.get("/ok", (c) => c.json({ ok: true }, 200));
    app.get("/bad", (c) => c.json({ error: "bad" }, 400));
    app.get("/fail", (c) => c.json({ error: "fail" }, 500));

    const okRes = await app.request("/ok");
    expect(okRes.status).toBe(200);
    expect(infoMock).toHaveBeenCalledTimes(1);

    const badRes = await app.request("/bad");
    expect(badRes.status).toBe(400);
    expect(warnMock).toHaveBeenCalledTimes(1);

    const failRes = await app.request("/fail");
    expect(failRes.status).toBe(500);
    expect(errorMock).toHaveBeenCalledTimes(1);
  });
});
