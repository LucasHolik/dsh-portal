/**
 * The DSH range this plugin is tested against. Kept in step with `engines.dsh`
 * in package.json by `test/compat.test.mjs`.
 */
export const TESTED_DSH_RANGE = '>=0.2.2-rc.5 <0.3.0'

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
 * The subset of the Host context the probe reads. Both services are optional in
 * the type because a changed Host is exactly what the probe exists to detect.
 *
 * @typedef {object} ProbeContext
 * @property {{ getOrigin?: () => string }} [webServer]
 * @property {{ authenticatedUrl?: (url: string) => string }} [connection]
 */

/**
 * Probe the Host contract before the plugin registers any effect.
 *
 * Both services and methods must exist, `getOrigin()` must return a valid
 * `http:` or `https:` URL, and `authenticatedUrl(origin)` must return a
 * non-empty string. The tokenised URL is used once for the probe and discarded:
 * it is never stored, logged or included in an error.
 *
 * @param {ProbeContext} ctx
 * @returns {string} The captured, validated loopback origin.
 * @throws {CompatibilityError} When the Host does not implement the contract.
 */
export function probeCompatibility(ctx) {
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

  const connection = ctx?.connection
  if (
    connection === null ||
    connection === undefined ||
    typeof connection.authenticatedUrl !== 'function'
  ) {
    throw new CompatibilityError('ctx.connection.authenticatedUrl', 'is missing or not a function')
  }

  /** @type {string} */
  let authenticatedUrl
  try {
    authenticatedUrl = connection.authenticatedUrl(origin)
  } catch {
    // The thrown error may carry the tokenised URL, so it is never attached.
    throw new CompatibilityError('ctx.connection.authenticatedUrl', 'threw an error')
  }

  if (typeof authenticatedUrl !== 'string' || authenticatedUrl.length === 0) {
    throw new CompatibilityError(
      'ctx.connection.authenticatedUrl',
      'did not return a non-empty string',
    )
  }

  return origin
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
