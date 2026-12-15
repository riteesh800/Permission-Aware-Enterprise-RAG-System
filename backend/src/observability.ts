import pino from "pino";

const baseLogger = pino({
  level: process.env.LOG_LEVEL || "info",
  timestamp: () => `,"timestamp":"${new Date().toISOString()}"`,
  formatters: {
    level: (label) => ({ level: label }),
  },
});

export function getLogger(name = "permission_rag") {
  return baseLogger.child({ logger: name });
}
