/**
 * The lifecycle states of one supervised listener. A retry keeps the
 * `retrying` state until an attempt reaches `listening`, so a status reader
 * sees why the listener is down while a new attempt is in flight.
 *
 * @typedef {'starting' | 'listening' | 'retrying' | 'failed' | 'closed'} ListenerState
 */

/**
 * A token-free view of one listener for the status surface in Part 3.
 *
 * @typedef {object} ListenerStatus
 * @property {string} address Configured bind address.
 * @property {number} port Configured port.
 * @property {ListenerState} state Current lifecycle state.
 * @property {{ code: string | null, message: string } | null} lastError Last failed attempt, or null.
 * @property {string[]} [allow] Configured source-address allowlist, copied for
 *   the reader. Absent when the listener allows every address.
 */

/**
 * The smallest shape the supervisor needs from a listener. The rest of the
 * entry is passed back to `createServer` untouched, so TLS material or any
 * future per-listener option stays out of this module.
 *
 * @typedef {object} ListenerIdentity
 * @property {string} address
 * @property {number} port
 * @property {string[]} [allow] Configured allowlist, if any.
 */

/**
 * The logger surface used by the supervisor. Only messages are logged; no
 * listener option, token or cookie is included.
 *
 * @typedef {object} SupervisorLogger
 * @property {(message: string) => void} [info]
 * @property {(message: string) => void} [warn]
 * @property {(message: string) => void} [error]
 */

/**
 * @typedef {object} ListenerSupervisorOptions
 * @property {ListenerIdentity[]} listeners Listeners to supervise, in configuration order.
 * @property {(listener: ListenerIdentity) => import('node:http').Server} createServer
 *   Builds a fresh, unstarted server for one attempt. Called again for each
 *   retry, so an attempt never reuses a failed server.
 * @property {(request: import('node:http').IncomingMessage, socket: import('node:stream').Duplex, head: Buffer) => void} [upgradeHandler]
 *   Attached to every server the supervisor creates.
 * @property {SupervisorLogger} [logger] Host logger for state transitions.
 * @property {number} [retryBaseMs] First retry delay. Internal, for tests.
 * @property {number} [retryMaxMs] Retry delay cap. Internal, for tests.
 */

/** The first retry delay, matching D-011. */
const DEFAULT_RETRY_BASE_MS = 1_000
/** The retry delay cap, matching D-011. */
const DEFAULT_RETRY_MAX_MS = 30_000
/** Errors that a later attempt can recover from. */
const RETRYABLE_ERROR_CODES = new Set([
  'EADDRINUSE',
  'EADDRNOTAVAIL',
  'ENETDOWN',
  'ENETUNREACH',
  'EACCES',
])

/**
 * Supervise a set of listeners for the lifetime of one activation.
 *
 * Each listener owns its own state, server and retry timer. A retryable bind
 * failure schedules an indefinite exponential back-off and creates a fresh
 * server for every attempt; any other failure stops that listener only. The
 * constructor starts every listener immediately, and `close` cancels all
 * timers and closes all servers, leaving no handle behind.
 *
 * @param {ListenerSupervisorOptions} options
 * @returns {{ status: () => ListenerStatus[], close: () => void }}
 */
export function createListenerSupervisor({
  listeners,
  createServer,
  upgradeHandler,
  logger,
  retryBaseMs = DEFAULT_RETRY_BASE_MS,
  retryMaxMs = DEFAULT_RETRY_MAX_MS,
}) {
  const baseDelay = normaliseDelay(retryBaseMs, DEFAULT_RETRY_BASE_MS)
  const maxDelay = Math.max(baseDelay, normaliseDelay(retryMaxMs, DEFAULT_RETRY_MAX_MS))

  /** @type {Array<{ listener: ListenerIdentity, state: ListenerState, server: import('node:http').Server | null, timer: NodeJS.Timeout | null, attempts: number, failures: number, lastError: { code: string | null, message: string } | null }>} */
  const records = listeners.map((listener) => ({
    listener,
    state: /** @type {ListenerState} */ ('starting'),
    server: null,
    timer: null,
    attempts: 0,
    failures: 0,
    lastError: null,
  }))

  for (const record of records) attempt(record)

  return { status, close }

  /**
   * Start one fresh server attempt for a record. Any failure is contained to
   * this record: a throwing factory, a synchronous `listen` error and the
   * asynchronous `error` event all take the same path.
   *
   * @param {(typeof records)[number]} record
   */
  function attempt(record) {
    if (record.state !== 'starting' && record.state !== 'retrying') return

    record.attempts += 1

    /** @type {import('node:http').Server} */
    let server
    try {
      server = createServer(record.listener)
    } catch (error) {
      record.lastError = describeFailure(error)
      fail(record)
      return
    }

    record.server = server
    if (typeof upgradeHandler === 'function') server.on('upgrade', upgradeHandler)

    server.once('listening', () => {
      if (record.state === 'closed' || record.server !== server) {
        closeServer(server)
        return
      }
      record.failures = 0
      record.state = 'listening'
      log('info', `${prefix(record)} is listening`)
    })

    // Kept for the whole server lifetime, not just until listening: a late
    // error must never become an unhandled event in the Host process.
    server.on('error', (error) => {
      if (record.state === 'closed') return
      if (record.server !== server) {
        closeServer(server)
        return
      }

      record.lastError = describeFailure(error)
      record.server = null
      closeServer(server)

      if (isRetryable(error)) {
        scheduleRetry(record)
      } else {
        fail(record)
      }
    })

    try {
      server.listen({ host: record.listener.address, port: record.listener.port })
    } catch (error) {
      if (record.server !== server) return
      record.lastError = describeFailure(error)
      record.server = null
      closeServer(server)

      if (isRetryable(error)) {
        scheduleRetry(record)
      } else {
        fail(record)
      }
    }
  }

  /**
   * Enter `retrying` and schedule the next attempt with exponential back-off.
   * The failure count is reset by a successful `listening`, so a recovered
   * listener starts again at the base delay.
   *
   * @param {(typeof records)[number]} record
   */
  function scheduleRetry(record) {
    record.failures += 1
    record.state = 'retrying'
    const delay = Math.min(baseDelay * 2 ** (record.failures - 1), maxDelay)
    log(
      'warn',
      `${prefix(record)} is retrying after attempt ${record.attempts} failed: ${formatLastError(record.lastError)}; next attempt in ${delay} ms`,
    )

    record.timer = setTimeout(() => {
      record.timer = null
      if (record.state === 'closed') return
      attempt(record)
    }, delay)
  }

  /**
   * Mark one listener as permanently failed. Other listeners are untouched and
   * the Host stays up.
   *
   * @param {(typeof records)[number]} record
   */
  function fail(record) {
    record.state = 'failed'
    log(
      'error',
      `${prefix(record)} failed: ${formatLastError(record.lastError)}; it will not be retried`,
    )
  }

  /**
   * Cancel every timer and close every server. Idempotent, and safe to call
   * while a retry is pending or a server is still starting.
   */
  function close() {
    for (const record of records) {
      if (record.timer !== null) {
        clearTimeout(record.timer)
        record.timer = null
      }

      const server = record.server
      record.server = null
      if (server !== null) closeServer(server)

      if (record.state !== 'closed') {
        record.state = 'closed'
        log('info', `${prefix(record)} closed`)
      }
    }
  }

  /**
   * A fresh snapshot with no server, timer, TLS material or logger in it. Each
   * caller receives its own copy, so a reader cannot mutate the supervisor or
   * the configured allowlist.
   *
   * @returns {ListenerStatus[]}
   */
  function status() {
    return records.map((record) => {
      /** @type {ListenerStatus} */
      const snapshot = {
        address: record.listener.address,
        port: record.listener.port,
        state: record.state,
        lastError:
          record.lastError === null
            ? null
            : { code: record.lastError.code, message: record.lastError.message },
      }

      // Only a configured list appears, so an omitted allowlist stays out of
      // the snapshot and the panel can read its absence as "allow every
      // address". The copy keeps a reader from changing the configuration.
      if (Array.isArray(record.listener.allow)) snapshot.allow = [...record.listener.allow]
      return snapshot
    })
  }

  /**
   * Log one state transition. A logger without the requested level falls back
   * to `warn` for warnings and errors, so a minimal Host logger still reports
   * failures; informational transitions stay informational.
   *
   * @param {'info' | 'warn' | 'error'} level
   * @param {string} message
   */
  function log(level, message) {
    const method = logger?.[level]
    if (typeof method === 'function') {
      method.call(logger, message)
      return
    }
    if (level !== 'info' && typeof logger?.warn === 'function') logger.warn(message)
  }

  /**
   * @param {(typeof records)[number]} record
   * @returns {string}
   */
  function prefix(record) {
    return `dsh-portal: listener ${formatTarget(record.listener)}`
  }
}

/**
 * @param {ListenerIdentity} listener
 * @returns {string}
 */
function formatTarget(listener) {
  const host = listener.address.includes(':') ? `[${listener.address}]` : listener.address
  return `${host}:${listener.port}`
}

/**
 * @param {number} value
 * @param {number} fallback
 * @returns {number}
 */
function normaliseDelay(value, fallback) {
  return Number.isFinite(value) && value >= 0 ? value : fallback
}

/**
 * @param {unknown} error
 * @returns {{ code: string | null, message: string }}
 */
function describeFailure(error) {
  return {
    code: errorCode(error),
    message: error instanceof Error ? error.message : String(error),
  }
}

/**
 * @param {unknown} error
 * @returns {string | null}
 */
function errorCode(error) {
  if (error === null || typeof error !== 'object' || !('code' in error)) return null
  return typeof error.code === 'string' ? error.code : null
}

/**
 * @param {unknown} error
 * @returns {boolean}
 */
function isRetryable(error) {
  const code = errorCode(error)
  return code !== null && RETRYABLE_ERROR_CODES.has(code)
}

/**
 * @param {{ code: string | null, message: string } | null} lastError
 * @returns {string}
 */
function formatLastError(lastError) {
  if (lastError === null) return 'unknown error'
  return lastError.code === null ? lastError.message : `${lastError.code}: ${lastError.message}`
}

/**
 * Close one server without waiting for open connections, so teardown cannot
 * hang on an event stream.
 *
 * @param {import('node:http').Server} server
 */
function closeServer(server) {
  try {
    server.closeAllConnections?.()
  } catch {
    // The server is already gone; there is nothing left to release.
  }
  try {
    server.close()
  } catch {
    // A server that never listened has nothing to close.
  }
}
