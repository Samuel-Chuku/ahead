import { pino, type DestinationStream, type Logger } from "pino";

export type { Logger };

/** Field names that hold secrets; redacted wherever they appear, as a backstop. */
const SECRET_FIELDS = ["privateKey", "key", "secret", "apiKey", "AGENT_PRIVATE_KEY", "NEARAI_API_KEY", "DISCORD_WEBHOOK_URL", "authorization"];

/** JSON-lines logger (stdout unless a destination is given). Secret-named fields are redacted. */
export function createLogger(level = process.env.LOG_LEVEL ?? "info", destination?: DestinationStream): Logger {
  return pino(
    {
      level,
      base: { service: "ahead-agent" },
      redact: { paths: SECRET_FIELDS.flatMap((f) => [f, `*.${f}`]), censor: "[redacted]" },
    },
    destination,
  );
}

export const silentLogger: Logger = pino({ level: "silent" });
