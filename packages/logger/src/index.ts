export { createLogger, getChildLogger, resolveOtelTransport, getOpenObserveSink, __resetOpenObserveSinks } from "./logger";
export type { Logger } from "./logger";
export { DEFAULT_REDACT } from "./config";
export type { LogLevel, LoggerConfig } from "./config";
export { OpenObserveSink, createPinoOpenObserveStream, getOpenObserveConfigFromEnv, pinoLevelToOpenObserve, pinoRecordToOpenObserve } from "./openobserve";
export type { OpenObserveConfig, OpenObserveEntry } from "./openobserve";
