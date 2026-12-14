/**
 * The DSH range this plugin is tested against. Kept in step with `engines.dsh`
 * in package.json by `test/compat.test.mjs`.
 */
export const TESTED_DSH_RANGE = '>=0.2.2-rc.5 <0.4.0'

/**
 * Raised when the running Host does not provide the services and helpers this
 * plugin depends on. The message names the missing contract and the tested DSH
 * range, and deliberately never contains the tokenised login URL.
 */
export class CompatibilityError extends Error {
  /**
   * @param {string} contract Dotted path of the missing or changed contract.
   * @param {string} reason Short, token-free description of the failure.
   */
  constructor(contract, reason) {
    super(
      `dsh-portal: incompatible DeepSeek Harness: ${contract} ${reason}; this plugin supports DSH ${TESTED_DSH_RANGE}`,
    )
    this.name = 'CompatibilityError'
    this.contract = contract
  }
}

/**
 * One entry URL record appended to the `webserver/entry-url` event.
 *
 * @typedef {object} WebEntryUrl
 * @property {string} label Output prefix such as `dsh web`.
 * @property {string} url Complete entry URL, including any provider credential.
 * @property {boolean} open Whether automatic browser handoff may open it.
 */

/**
 * The subset of the Host context the probe reads. The services and the event
 * emitter are optional in the type because a changed Host is exactly what the
 * probe exists to detect.
 *
 * @typedef {object} ProbeContext
 * @property {{ getOrigin?: () => string }} [webServer]
 * @property {{ authenticatedUrl?: (url: string) => string }} [connection]
 * @property {(thisArg: unknown, event: string, ...args: unknown[]) => void} [emit]
 * @property {(name: string) => unknown} [get]
 */

/**
 * The captured origin and the resolver for its tokenised entry URL. The
 * resolver returns a fresh URL to its caller; no URL is stored in this object.
 *
 * @typedef {object} HostContract
 * @property {string} origin The captured, validated loopback origin.
 * @property {() => string | Promise<string>} resolveEntryUrl
 *   Resolves a non-empty tokenised entry URL for the captured origin.
 */

/**
 * Probe the Host contract before the plugin registers any effect, capturing
 * the origin together with an entry-URL resolver for that fixed origin.
 *
 * Both services and methods must exist, `getOrigin()` must return a valid
 * `http:` or `https:` URL, and the Host must provide a tokenised entry URL. The
 * legacy `ctx.connection.authenticatedUrl(origin)` is preferred when present;
 * otherwise the resolver emits `webserver/entry-url` with the WebServer as
 * `this` and selects a non-empty entry URL, preferring the `dsh web` entry.
 *
 * A legacy resolver is proved once here and its tokenised URL is discarded. An
 * event resolver is proved only structurally: the token provider registers its
 * listener after its own asynchronous apply, so the event is resolved lazily at
 * the first exchange. No tokenised URL is stored, logged or included in an
 * error or in the returned contract.
 *
 * @param {ProbeContext} ctx
 * @returns {HostContract} The captured origin and its resolver.
 * @throws {CompatibilityError} When the Host does not implement the contract.
 */
export function probeCompatibility(ctx) {
  const origin = readOrigin(ctx)
  const resolveEntryUrl = createEntryUrlResolver(ctx, origin)
  return { origin, resolveEntryUrl }
}

/**
 * Read and validate the Host origin before anything else is captured.
 *
 * @param {ProbeContext} ctx
 * @returns {string}
 * @throws {CompatibilityError} When the origin contract is missing or invalid.
 */
function readOrigin(ctx) {
  const webServer = ctx?.webServer
  if (webServer === null || webServer === undefined || typeof webServer.getOrigin !== 'function') {
    throw new CompatibilityError('ctx.webServer.getOrigin', 'is missing or not a function')
  }

  /** @type {string} */
  let origin
  try {
    origin = webServer.getOrigin()
  } catch {
    throw new CompatibilityError('ctx.webServer.getOrigin', 'threw an error')
  }

  if (typeof origin !== 'string' || !isSupportedOrigin(origin)) {
    throw new CompatibilityError(
      'ctx.webServer.getOrigin',
      'did not return a valid http: or https: URL',
    )
  }

  return origin
}

/**
 * Build the resolver once, choosing the legacy method when it exists and the
 * event seam otherwise. The method or emitter is captured at this point, so a
 * later Host mutation cannot move the chosen seam.
 *
 * @param {ProbeContext} ctx
 * @param {string} origin
 * @returns {() => string | Promise<string>}
 * @throws {CompatibilityError} When neither seam is available.
 */
function createEntryUrlResolver(ctx, origin) {
  const connection = ctx?.connection
  if (
    connection !== null &&
    connection !== undefined &&
    typeof connection.authenticatedUrl === 'function'
  ) {
    // Preserve the service as `this` for the legacy helper.
    const authenticatedUrl = connection.authenticatedUrl
    const resolveLegacy = () => {
      /** @type {string} */
      let authenticated
      try {
        authenticated = authenticatedUrl.call(connection, origin)
      } catch {
        // The thrown error may carry the tokenised URL, so it is never attached.
        throw new CompatibilityError('ctx.connection.authenticatedUrl', 'threw an error')
      }

      if (typeof authenticated !== 'string' || authenticated.length === 0) {
        throw new CompatibilityError(
          'ctx.connection.authenticatedUrl',
          'did not return a non-empty string',
        )
      }
      return authenticated
    }

    // Prove the legacy seam now, then discard the tokenised value.
    resolveLegacy()
    return resolveLegacy
  }

  if (typeof ctx?.emit !== 'function') {
    throw new CompatibilityError(
      'ctx.connection.authenticatedUrl',
      'is missing or not a function, and webserver/entry-url is unavailable',
    )
  }

  const emit = ctx.emit
  const webServer = ctx.webServer
  /**
   * Emit the event once and select a non-empty entry URL, if any.
   *
   * @returns {string | null}
   * @throws {CompatibilityError} When a listener throws.
   */
  function emitEntryUrl() {
    /** @type {WebEntryUrl[]} */
    const entries = []
    try {
      emit.call(ctx, webServer, 'webserver/entry-url', origin, entries)
    } catch {
      // The thrown error may carry a tokenised entry URL, so it is never attached.
      throw new CompatibilityError('webserver/entry-url', 'threw an error')
    }

    return selectEntryUrl(entries)
  }

  return async () => {
    const first = emitEntryUrl()
    if (first !== null) return first

    // The token provider may still be inside its asynchronous apply when the
    // first exchange arrives. Wait for the Host loader to settle, then give
    // the provider one more chance to contribute an entry.
    await waitForLoader(ctx)

    const second = emitEntryUrl()
    if (second !== null) return second

    throw new CompatibilityError('webserver/entry-url', 'did not provide a non-empty entry URL')
  }
}

/**
 * Wait for the optional Host loader service to settle its pending import and
 * lifecycle tasks. A missing loader, a lookup failure or a rejected wait is
 * ignored: the resolver still emits the event once more and fails closed if no
 * entry appears.
 *
 * @param {ProbeContext} ctx
 * @returns {Promise<void>}
 */
async function waitForLoader(ctx) {
  if (typeof ctx?.get !== 'function') return

  /** @type {unknown} */
  let loader
  try {
    loader = ctx.get('loader')
  } catch {
    return
  }

  if (loader === null || loader === undefined || typeof loader !== 'object') return
  const awaitLoader = /** @type {{ await?: unknown }} */ (loader).await
  if (typeof awaitLoader !== 'function') return

  try {
    await awaitLoader.call(loader)
  } catch {
    // A failed loader still leaves the event retry below, which fails closed
    // with the named compatibility error when no entry URL appears.
  }
}

/**
 * Select a non-empty entry URL, preferring the entry the token provider
 * contributes under the `dsh web` label. Malformed records are skipped without
 * echoing their value anywhere.
 *
 * @param {WebEntryUrl[]} entries
 * @returns {string | null}
 */
function selectEntryUrl(entries) {
  /** @type {string | null} */
  let fallback = null
  for (const entry of entries) {
    if (entry === null || typeof entry !== 'object') continue
    const url = entry.url
    if (typeof url !== 'string' || url.length === 0) continue
    if (entry.label === 'dsh web') return url
    if (fallback === null) fallback = url
  }
  return fallback
}

/**
 * A URL the proxy can dial: a valid absolute `http:` or `https:` URL with a
 * host. The value itself is not echoed in an error, because a caller could
 * pass a tokenised form by mistake.
 *
 * @param {string} value
 * @returns {boolean}
 */
function isSupportedOrigin(value) {
  /** @type {URL} */
  let url
  try {
    url = new URL(value)
  } catch {
    return false
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
  return url.hostname.length > 0
}
