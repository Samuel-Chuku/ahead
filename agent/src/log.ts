import { pino, type Logger } from "pino";

export type { Logger };

/** JSON-lines logger. Anything under a key named like a secret is redacted, as a backstop. */
export function createLogger(level = process.env.LOG_LEVEL ?? "info"): Logger {
  return pino({
    level,
    base: { service: "ahead-agent" },
    redact: { paths: ["privateKey", "*.privateKey", "key", "*.key", "secret", "*.secret"], censor: "[redacted]" },
  });
}

export const silentLogger: Logger = pino({ level: "silent" });
