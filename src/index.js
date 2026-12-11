import { readFileSync } from 'node:fs'
import { createServer as createHttpServer } from 'node:http'
import { createServer as createHttpsServer } from 'node:https'
import { resolveConfig } from './config.js'
import { createCookieSession } from './cookie.js'
import { createProxyHandler } from './proxy.js'
import { createUpgradeHandler } from './upgrade.js'

export const inject = ['webServer', 'connection']

/**
 * @typedef {object} PortalLogger
 * @property {(...args: unknown[]) => void} [warn]
 */

/**
 * @typedef {object} PortalContext
 * @property {(callback: () => () => void, name?: string) => unknown} effect
 * @property {PortalLogger} [logger]
 * @property {{ getOrigin: () => string }} webServer Host web server service.
 * @property {{ authenticatedUrl: (url: string) => string }} connection Host connection service.
 */

/**
 * @typedef {object} ListenerConfig
 * @property {string} address Concrete IPv4 or IPv6 literal to bind.
 * @property {number} port Port to bind, 1 through 65535.
 * @property {{ certFile: string, keyFile: string }} [tls] Present to serve HTTPS.
 */

/**
 * @typedef {(request: import('node:http').IncomingMessage, socket: import('node:stream').Duplex, head: Buffer) => void} UpgradeHandler
 */

/**
 * Cordis Host plugin entry point.
 *
 * The configuration is validated synchronously, before any effect is
 * registered, so an invalid listener cannot leave a half-started process. An
 * empty listener list starts nothing and registers nothing.
 *
 * @param {PortalContext} ctx
 * @param {unknown} config
 */
export function apply(ctx, config) {
  const { listeners } = resolveConfig(config)
  if (listeners.length === 0) return

  const origin = ctx.webServer.getOrigin()
  const session = createCookieSession({
    origin,
    authenticatedUrl: (url) => ctx.connection.authenticatedUrl(url),
  })
  const proxyHandler = createProxyHandler({ origin, session })
  const upgrade = createUpgradeHandler({ origin, session })

  ctx.effect(() => {
    const servers = startListeners(listeners, ctx, proxyHandler, upgrade.handler)
    return () => {
      // Upgraded sockets are no longer tracked by the HTTP server, so the
      // relay must release them before the listeners close.
      upgrade.close()
      for (const server of servers) closeServer(server)
    }
  }, 'dsh-portal.listeners')
}

/**
 * Create and start one server per listener. If a later listener fails, the
 * earlier ones are closed before the error propagates.
 *
 * @param {ListenerConfig[]} listeners
 * @param {PortalContext} ctx
 * @param {(request: import('node:http').IncomingMessage, response: import('node:http').ServerResponse) => void} handler
 * @param {UpgradeHandler} upgradeHandler
 * @returns {import('node:http').Server[]}
 */
function startListeners(listeners, ctx, handler, upgradeHandler) {
  /** @type {import('node:http').Server[]} */
  const servers = []
  try {
    for (const listener of listeners) {
      servers.push(startListener(listener, ctx, handler, upgradeHandler))
    }
    return servers
  } catch (error) {
    for (const server of servers) closeServer(server)
    throw error
  }
}

/**
 * @param {ListenerConfig} listener
 * @param {PortalContext} ctx
 * @param {(request: import('node:http').IncomingMessage, response: import('node:http').ServerResponse) => void} handler
 * @param {UpgradeHandler} upgradeHandler
 * @returns {import('node:http').Server}
 */
function startListener(listener, ctx, handler, upgradeHandler) {
  const server = listener.tls
    ? createHttpsServer(readTlsPair(listener.tls), handler)
    : createHttpServer(handler)

  // Upgrades are registered on the listener's own server, not on the Host's
  // web server, because the Host's server owns a different address.
  server.on('upgrade', upgradeHandler)

  // An asynchronous listen failure is a per-listener problem: report it and
  // leave the Host running. Retry is Phase 3 (E-001).
  server.on('error', (error) => {
    ctx.logger?.warn?.(
      `dsh-portal: listener ${formatTarget(listener)} failed: ${describeError(error)}`,
    )
  })

  server.listen({ host: listener.address, port: listener.port })
  return server
}

/**
 * Read the PEM material once, at activation. The material is never re-read,
 * and a read failure is reported against the file that could not be read.
 *
 * @param {{ certFile: string, keyFile: string }} tls
 * @returns {{ cert: Buffer, key: Buffer }}
 */
function readTlsPair(tls) {
  return {
    cert: readTlsFile(tls.certFile, 'TLS certificate'),
    key: readTlsFile(tls.keyFile, 'TLS key'),
  }
}

/**
 * @param {string} file
 * @param {string} label
 * @returns {Buffer}
 */
function readTlsFile(file, label) {
  try {
    return readFileSync(file)
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause)
    throw new Error(`dsh-portal: cannot read ${label} file ${file}: ${reason}`, { cause })
  }
}

/**
 * Close one server without waiting for open connections, so teardown cannot
 * hang on an event stream. `closeAllConnections` is available on both HTTP and
 * HTTPS servers in the supported Node versions.
 *
 * @param {import('node:http').Server} server
 */
function closeServer(server) {
  server.closeAllConnections?.()
  server.close()
}

/**
 * @param {ListenerConfig} listener
 * @returns {string}
 */
function formatTarget(listener) {
  const host = listener.address.includes(':') ? `[${listener.address}]` : listener.address
  return `${host}:${listener.port}`
}

/**
 * @param {unknown} error
 * @returns {string}
 */
function describeError(error) {
  return error instanceof Error ? error.message : String(error)
}
