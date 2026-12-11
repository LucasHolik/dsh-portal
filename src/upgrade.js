import { STATUS_CODES, request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { CookieExchangeError } from './cookie.js'
import { rewriteRequestHeaders } from './proxy.js'

/** @typedef {Record<string, string | string[] | undefined>} HeaderRecord */

/**
 * The subset of the cookie session the relay uses. A socket cannot be
 * replayed, so the relay authorises the handshake once and never retries.
 *
 * @typedef {object} CookieAuthorizer
 * @property {(headers: HeaderRecord) => Promise<HeaderRecord>} authorize
 */

/**
 * @typedef {object} UpgradeOptions
 * @property {string} origin Loopback origin of the Host web server.
 * @property {CookieAuthorizer} session Owner-cookie session used to authorise
 *   the handshake request.
 */

/**
 * Headers that frame a single HTTP response and are rebuilt for the raw
 * refusal written back to the client.
 */
const REFUSAL_HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'content-length',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
])

/**
 * Headers that belong to the 101 response itself and are replaced or omitted
 * when the handshake is relayed.
 */
const SWITCHING_PROTOCOLS_OMITTED_HEADERS = new Set([
  'content-length',
  'keep-alive',
  'trailer',
  'transfer-encoding',
])

/**
 * @typedef {object} UpgradeRelay
 * @property {(request: import('node:http').IncomingMessage, socket: import('node:stream').Duplex, head: Buffer) => void} handler
 *   The server's `upgrade` listener.
 * @property {() => void} close Destroys every live relay socket, so a listener
 *   can be disposed without leaving upgraded connections behind.
 */

/**
 * Create the upgrade handler for one fixed loopback origin.
 *
 * The handler rewrites the handshake exactly as the HTTP proxy rewrites a
 * request: the dial target is parsed once, `Host` and a present `Origin` are
 * replaced with the loopback authority, the client's cookie is replaced by the
 * owner cookie through the session's `authorize` seam, and hop-by-hop headers
 * other than the handshake's own `Connection` and `Upgrade` are dropped.
 *
 * After a `101` the bytes are piped in both directions without frame parsing.
 * The relay owns both sockets from then on and releases them exactly once.
 * `close` releases the sockets that are still live when the listener goes away.
 *
 * @param {UpgradeOptions} options
 * @returns {UpgradeRelay}
 */
export function createUpgradeHandler({ origin, session }) {
  const target = new URL(origin)
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    throw new Error(`dsh-portal: unsupported origin protocol ${target.protocol}`)
  }

  /** @type {Set<import('node:stream').Duplex>} */
  const liveSockets = new Set()

  const transport = target.protocol === 'https:' ? httpsRequest : httpRequest
  // Node's URL keeps IPv6 brackets, but the socket host option must not.
  const dialHost = target.hostname.startsWith('[')
    ? target.hostname.slice(1, -1)
    : target.hostname
  const dialPort = target.port === '' ? undefined : Number(target.port)
  const authority = target.host
  const rewrittenOrigin = target.origin

  /**
   * The server's `upgrade` event has no error channel, so the handler never
   * rejects and never throws: every failure ends the client socket with a
   * short, token-free status.
   *
   * @param {import('node:http').IncomingMessage} request
   * @param {import('node:stream').Duplex} socket
   * @param {Buffer} head
   */
  function handler(request, socket, head) {
    liveSockets.add(socket)
    // Node removes its own socket error listener when it emits `upgrade`, so
    // keep one for the whole connection: a client reset on any path, whether
    // the handshake relays, refuses or fails, must never be unhandled.
    socket.on('error', absorbError)
    socket.once('close', () => {
      liveSockets.delete(socket)
      socket.off('error', absorbError)
    })

    relay(request, socket, head).catch(() => {
      answer(socket, 502, 'the origin is unreachable')
    })
  }

  /** Destroy every socket that still belongs to this relay. */
  function close() {
    for (const socket of liveSockets) destroyQuietly(socket)
    liveSockets.clear()
  }

  return { handler, close }

  /**
   * @param {import('node:http').IncomingMessage} request
   * @param {import('node:stream').Duplex} socket
   * @param {Buffer} head
   */
  async function relay(request, socket, head) {
    /** @type {import('node:http').ClientRequest | null} */
    let outbound = null
    /** The handshake has concluded: a relay, a refusal or an answer. */
    let concluded = false
    /**
     * The client left before the handshake concluded. A FIN leaves the socket
     * half-open rather than destroyed, so `destroyed` alone cannot tell.
     */
    let clientAborted = false

    /** Stop the pre-handshake guards applying after the handshake concludes. */
    function conclude() {
      if (concluded) return false
      concluded = true
      socket.off('error', onClientError)
      socket.off('close', onClientClose)
      socket.off('end', onClientEnd)
      return true
    }

    /**
     * The client can leave while the session is resolving or while the origin
     * is dialled. Until the handshake concludes there is no relay teardown, so
     * release the outbound request here and close a half-open client socket.
     *
     * @param {boolean} clientError
     */
    function abortHandshake(clientError) {
      clientAborted = true
      if (!conclude()) return
      destroyQuietly(outbound)
      if (clientError) {
        destroyQuietly(socket)
      } else {
        endQuietly(socket)
      }
    }

    const onClientEnd = () => abortHandshake(false)
    const onClientClose = () => abortHandshake(false)
    const onClientError = () => abortHandshake(true)

    socket.once('error', onClientError)
    socket.once('close', onClientClose)
    socket.once('end', onClientEnd)

    /** @type {URL} */
    let requestUrl
    try {
      // Only the pathname and query are used, so an absolute-form request line
      // can never move the dial target.
      requestUrl = new URL(request.url ?? '/', origin)
    } catch {
      conclude()
      if (clientAborted) return
      answer(socket, 400, 'malformed request URL')
      return
    }

    const path = `${requestUrl.pathname}${requestUrl.search}`
    const baseHeaders = rewriteUpgradeRequestHeaders(
      request.headers,
      authority,
      rewrittenOrigin,
    )

    /** @type {HeaderRecord} */
    let headers
    try {
      headers = await session.authorize(baseHeaders)
    } catch (error) {
      conclude()
      if (clientAborted) return
      if (error instanceof CookieExchangeError) {
        answer(socket, 503, 'the owner cookie is unavailable')
      } else {
        answer(socket, 502, 'the origin is unreachable')
      }
      return
    }

    // The client can have half-closed while the session was resolving, which
    // leaves the socket alive but unable to complete a handshake.
    if (clientAborted || socket.destroyed) {
      conclude()
      return
    }

    try {
      outbound = transport({
        protocol: target.protocol,
        hostname: dialHost,
        port: dialPort,
        method: 'GET',
        path,
        headers,
        agent: false,
      })
    } catch {
      conclude()
      if (clientAborted) return
      answer(socket, 502, 'the origin is unreachable')
      return
    }

    outbound.once('upgrade', (originResponse, originSocket, originHead) => {
      conclude()
      if (clientAborted || socket.destroyed || originSocket.destroyed) {
        destroyQuietly(originSocket)
        destroyQuietly(socket)
        return
      }

      try {
        socket.write(switchingProtocols(originResponse))
      } catch {
        destroyQuietly(originSocket)
        destroyQuietly(socket)
        return
      }

      // Bytes the two peers sent in the same packet as their headers are not
      // part of the HTTP message and must survive the handshake.
      writeIfPresent(originSocket, head)
      writeIfPresent(socket, originHead)
      if (clientAborted || socket.destroyed || originSocket.destroyed) {
        destroyQuietly(originSocket)
        destroyQuietly(socket)
        return
      }
      relaySockets(socket, originSocket)
    })

    outbound.once('response', (originResponse) => {
      conclude()
      if (clientAborted || socket.destroyed) {
        destroyQuietly(originResponse)
        destroyQuietly(socket)
        return
      }
      relayRefusal(socket, originResponse)
    })

    outbound.once('error', () => {
      if (!conclude()) return
      if (clientAborted) {
        destroyQuietly(socket)
        return
      }
      answer(socket, 502, 'the origin is unreachable')
    })

    outbound.end()
  }

  /**
   * Copy the origin's `101` status and raw headers, preserving the negotiated
   * subprotocol and extensions. Framing headers have no meaning on a switched
   * connection and are omitted.
   *
   * @param {import('node:http').IncomingMessage} response
   * @returns {string}
   */
  function switchingProtocols(response) {
    const lines = ['HTTP/1.1 101 Switching Protocols']
    for (const [name, value] of rawHeaderEntries(response)) {
      if (SWITCHING_PROTOCOLS_OMITTED_HEADERS.has(name.toLowerCase())) continue
      lines.push(`${name}: ${value}`)
    }
    return `${lines.join('\r\n')}\r\n\r\n`
  }

  /**
   * Report a refused handshake to the client. The origin's status and
   * end-to-end headers are passed through; the body is buffered because a
   * WebSocket client expects a complete response, and the client socket is
   * closed afterwards (E-009).
   *
   * @param {import('node:stream').Duplex} socket
   * @param {import('node:http').IncomingMessage} originResponse
   */
  function relayRefusal(socket, originResponse) {
    /** @type {Buffer[]} */
    const chunks = []

    originResponse.on('data', (chunk) => {
      chunks.push(chunk)
    })
    originResponse.once('error', () => {
      destroyQuietly(socket)
    })
    originResponse.once('end', () => {
      if (socket.destroyed) return
      try {
        socket.end(refusalResponse(originResponse, Buffer.concat(chunks)))
      } catch {
        destroyQuietly(socket)
      }
    })

    socket.once('close', () => {
      destroyQuietly(originResponse)
    })
  }
}

/**
 * Rebuild the handshake headers from the client's request. `Connection` and
 * `Upgrade` are restored after the hop-by-hop drop because the origin needs
 * them, and the exact values the client sent are kept.
 *
 * @param {import('node:http').IncomingHttpHeaders} incoming
 * @param {string} authority
 * @param {string} origin
 * @returns {HeaderRecord}
 */
function rewriteUpgradeRequestHeaders(incoming, authority, origin) {
  const headers = rewriteRequestHeaders(incoming, authority, origin)
  // The de facto hop-by-hop header is not in the shared set yet (B-003), but a
  // handshake has no reason to carry it to the origin.
  delete headers['proxy-connection']
  headers.connection = 'Upgrade'
  headers.upgrade = firstHeaderValue(incoming.upgrade) ?? 'websocket'
  return headers
}

/**
 * A non-101 response as raw bytes, with a complete body and `Connection:
 * close`. The origin's end-to-end headers are preserved so a `404`, `401` or
 * redirect means the same thing to the client as it did to the proxy.
 *
 * @param {import('node:http').IncomingMessage} response
 * @param {Buffer} body
 * @returns {Buffer}
 */
function refusalResponse(response, body) {
  const status = response.statusCode ?? 502
  const reason = response.statusMessage ?? STATUS_CODES[status] ?? 'Error'
  const lines = [`HTTP/1.1 ${status} ${reason}`]

  for (const [name, value] of rawHeaderEntries(response)) {
    if (REFUSAL_HOP_BY_HOP_HEADERS.has(name.toLowerCase())) continue
    lines.push(`${name}: ${value}`)
  }

  lines.push(`content-length: ${body.length}`, 'connection: close', '', '')
  const head = Buffer.from(lines.join('\r\n'), 'latin1')
  return Buffer.concat([head, body])
}

/**
 * The origin's headers as name/value pairs, in the order the origin sent them.
 *
 * @param {import('node:http').IncomingMessage} response
 * @returns {[string, string][]}
 */
function rawHeaderEntries(response) {
  /** @type {[string, string][]} */
  const entries = []
  for (let index = 0; index < response.rawHeaders.length; index += 2) {
    const name = response.rawHeaders[index]
    const value = response.rawHeaders[index + 1]
    if (typeof name !== 'string' || typeof value !== 'string') continue
    entries.push([name, value])
  }
  return entries
}

/**
 * Pipe bytes in both directions and release both sockets exactly once when
 * either side closes or errors.
 *
 * @param {import('node:stream').Duplex} clientSocket
 * @param {import('node:stream').Duplex} originSocket
 */
function relaySockets(clientSocket, originSocket) {
  let tornDown = false

  function teardown() {
    if (tornDown) return
    tornDown = true

    clientSocket.off('close', teardown)
    clientSocket.off('end', teardown)
    originSocket.off('close', teardown)
    originSocket.off('end', teardown)
    unpipQuietly(clientSocket, originSocket)
    unpipQuietly(originSocket, clientSocket)
    destroyQuietly(originSocket)
    destroyQuietly(clientSocket)
  }

  clientSocket.once('close', teardown)
  clientSocket.once('end', teardown)
  clientSocket.once('error', teardown)
  originSocket.once('close', teardown)
  originSocket.once('end', teardown)
  originSocket.once('error', teardown)

  clientSocket.pipe(originSocket)
  originSocket.pipe(clientSocket)
}

/**
 * Write a short plain-text error on a socket that has not switched protocols.
 *
 * @param {import('node:stream').Duplex} socket
 * @param {number} status
 * @param {string} message
 */
function answer(socket, status, message) {
  if (socket.destroyed) return

  const body = `dsh-portal: ${message}\n`
  const reason = STATUS_CODES[status] ?? 'Error'
  const head =
    `HTTP/1.1 ${status} ${reason}\r\n` +
    'content-type: text/plain; charset=utf-8\r\n' +
    `content-length: ${Buffer.byteLength(body)}\r\n` +
    'cache-control: no-store\r\n' +
    'connection: close\r\n' +
    '\r\n'

  try {
    socket.end(`${head}${body}`)
  } catch {
    destroyQuietly(socket)
  }
}

/**
 * @param {import('node:stream').Duplex} socket
 * @param {Buffer} chunk
 */
function writeIfPresent(socket, chunk) {
  if (chunk.length === 0) return
  try {
    socket.write(chunk)
  } catch {
    destroyQuietly(socket)
  }
}

/**
 * @param {import('node:stream').Duplex} from
 * @param {import('node:stream').Duplex} to
 */
function unpipQuietly(from, to) {
  try {
    from.unpipe(to)
  } catch {
    // The streams are already gone; nothing is left to unpipe.
  }
}

/**
 * @param {string | string[] | undefined} value
 * @returns {string | undefined}
 */
function firstHeaderValue(value) {
  if (Array.isArray(value)) return value[0]
  return value
}

/**
 * Swallow a socket error that the relay has already handled, so Node never
 * turns a late client reset into an unhandled event.
 */
function absorbError() {}

/**
 * End a stream's writable side without letting an already-gone peer raise.
 *
 * @param {import('node:stream').Duplex} stream
 */
function endQuietly(stream) {
  if (stream.destroyed) return
  try {
    stream.end()
  } catch {
    destroyQuietly(stream)
  }
}

/**
 * Destroy a stream without letting teardown raise an error.
 *
 * @param {{ destroy?: () => void } | null | undefined} stream
 */
function destroyQuietly(stream) {
  if (stream === null || stream === undefined) return
  try {
    stream.destroy?.()
  } catch {
    // The stream is already gone; there is nothing left to release.
  }
}
