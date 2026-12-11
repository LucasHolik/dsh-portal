import { readFileSync } from 'node:fs'
import { createServer as createHttpServer } from 'node:http'
import { createServer as createHttpsServer } from 'node:https'
import { resolveConfig } from './config.js'

export const inject = ['webServer', 'connection']

/**
 * @typedef {object} PortalLogger
 * @property {(...args: unknown[]) => void} [warn]
 */

/**
 * @typedef {object} PortalContext
 * @property {(callback: () => () => void, name?: string) => unknown} effect
 * @property {PortalLogger} [logger]
 */

/**
 * @typedef {object} ListenerConfig
 * @property {string} address Concrete IPv4 or IPv6 literal to bind.
 * @property {number} port Port to bind, 1 through 65535.
 * @property {{ certFile: string, keyFile: string }} [tls] Present to serve HTTPS.
 */

/**
 * Interim request handler until Part 3 wires the proxy.
 *
 * It intentionally owns the full response lifecycle so replacing it with the
 * proxy is the only change that handler needs.
 *
 * @param {import('node:http').IncomingMessage} _request
 * @param {import('node:http').ServerResponse} response
 */
function interimProxyHandler(_request, response) {
  const body = 'dsh-portal: proxy not wired yet\n'
  response.writeHead(503, {
    'content-type': 'text/plain; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  })
  response.end(body)
}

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

  ctx.effect(() => {
    const servers = startListeners(listeners, ctx)
    return () => {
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
 * @returns {import('node:http').Server[]}
 */
function startListeners(listeners, ctx) {
  /** @type {import('node:http').Server[]} */
  const servers = []
  try {
    for (const listener of listeners) {
      servers.push(startListener(listener, ctx))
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
 * @returns {import('node:http').Server}
 */
function startListener(listener, ctx) {
  const server = listener.tls
    ? createHttpsServer(readTlsPair(listener.tls), interimProxyHandler)
    : createHttpServer(interimProxyHandler)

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
