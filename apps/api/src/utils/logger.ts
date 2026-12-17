import winston from "winston";
import { env, type Env } from "@/configs/env";

const { combine, timestamp, colorize, printf, json, errors } = winston.format;

const devFormat = combine(
  colorize({ all: true }),
  timestamp({ format: "HH:mm:ss" }),
  errors({ stack: true }),
  printf(({ timestamp: ts, level, message, stack, ...meta }) => {
    const metaKeys = Object.keys(meta);
    const metaStr = metaKeys.length > 0 ? ` ${JSON.stringify(meta)}` : "";
    const stackStr = stack ? `\n${String(stack)}` : "";
    return `${String(ts)} [${level}]: ${String(message)}${metaStr}${stackStr}`;
  }),
);

const prodFormat = combine(
  timestamp(),
  errors({ stack: true }),
  json(),
);

/**
 * Creates a Winston logger configured for the given runtime environment.
 * Uses colorized human-readable console output in development and structured JSON in production.
 */
export function createLogger(nodeEnv: Env["NODE_ENV"] = env.NODE_ENV): winston.Logger {
  const isProd = nodeEnv === "production";

  return winston.createLogger({
    level: isProd ? "info" : "debug",
    format: isProd ? prodFormat : devFormat,
    transports: [new winston.transports.Console()],
  });
}

export const logger = createLogger();
