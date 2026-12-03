// @dsh-bridge/table-bridge — one table + one configuration file = a business system that speaks Bridge v1.
export { createTableBridge, startTableBridge } from './app.mjs'
export { loadConfig, parseAccess, ConfigError, ROLES } from './config.mjs'
export { buildManifest, statusPayloadKeys, rolesWithAccess } from './manifest.mjs'
export { createSqlSource } from './sources/sql.mjs'
export { createBitableSource, fieldValue, BitableError } from './sources/bitable.mjs'
export { rowMatches } from './access.mjs'
export { q, quote, migrateState, STATE_SCHEMA } from './sql.mjs'
