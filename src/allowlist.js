import { BlockList, isIP } from 'node:net'

/**
 * A rule that is not a valid allowlist entry. `src/config.js` catches it and
 * wraps it in a `ConfigError` that names the offending field, so this module
 * stays free of the configuration module and there is no import cycle.
 */
export class AllowRuleError extends Error {
  /**
   * @param {string} message Reason, without the configuration field name.
   */
  constructor(message) {
    super(message)
    this.name = 'AllowRuleError'
  }
}

/**
 * The address families `net.BlockList` understands.
 *
 * @typedef {'ipv4' | 'ipv6'} AddressFamily
 */

/**
 * One parsed allowlist entry. An IPv4-mapped IPv6 entry whose prefix covers
 * the whole mapped tail is normalised to the IPv4 address it carries, so it
 * belongs to the IPv4 rules and can never match a genuine IPv6 remote. An
 * entry with a shorter prefix also covers ordinary IPv6 space, so it stays in
 * the IPv6 family and cannot match a normalised IPv4 remote.
 *
 * @typedef {object} AllowRule
 * @property {string} address Literal address, without a CIDR suffix.
 * @property {AddressFamily} family Address family whose rules this entry joins.
 * @property {number} prefix Prefix length in bits for that family.
 */

/**
 * Decides whether a socket remote address is inside one listener's allowlist.
 * Rules are kept per family and never cross it: an IPv4 rule, including a
 * normalised IPv4-mapped rule, checks only an IPv4 remote, and an IPv6 rule
 * checks only a non-mapped IPv6 remote. A broad IPv6 rule such as `::/0`
 * therefore cannot allow an IPv4 client.
 *
 * @typedef {object} AllowGuard
 * @property {(remoteAddress: string | null | undefined) => boolean} allows
 *   True when the address is inside the configured set. A configured list
 *   denies a missing or malformed address, so the check fails closed.
 */

const IPV4_BITS = 32
const IPV6_BITS = 128
/** Bits before the IPv4 tail of an IPv4-mapped IPv6 address. */
const MAPPED_PREFIX = 96
/** A decimal prefix without a sign or leading zeros. */
const PREFIX_PATTERN = /^(0|[1-9][0-9]*)$/

/**
 * Allow every remote address, including a missing one. This is the behaviour
 * of a listener that omits `allow`, so the default is unchanged.
 *
 * @type {AllowGuard}
 */
const ALLOW_ALL = Object.freeze({ allows: () => true })

/**
 * Parse one allowlist entry. An entry is an IPv4 or IPv6 literal, or a CIDR in
 * one of those families, with no hostname and no zone suffix. An IPv4-mapped
 * IPv6 entry is normalised to IPv4 when its prefix covers the mapped tail, so
 * it can match an IPv4 remote, which is itself normalised when it arrives. A
 * shorter prefix stays in the IPv6 family.
 *
 * @param {unknown} value Raw entry from the configuration.
 * @returns {AllowRule}
 * @throws {AllowRuleError} When the entry is not a valid literal or CIDR.
 */
export function parseAllowRule(value) {
  if (typeof value !== 'string' || value.length === 0) {
    throw new AllowRuleError('must be a non-empty IPv4 or IPv6 address or CIDR')
  }

  const slash = value.indexOf('/')
  const address = slash === -1 ? value : value.slice(0, slash)
  const prefixText = slash === -1 ? null : value.slice(slash + 1)

  if (address.includes('%')) {
    throw new AllowRuleError('must not have an IPv6 zone suffix')
  }

  const familyNumber = isIP(address)
  if (familyNumber === 0) {
    throw new AllowRuleError('must be an IPv4 or IPv6 literal or CIDR, not a hostname')
  }

  const family = familyNumber === 4 ? 'ipv4' : 'ipv6'
  const prefix = parsePrefix(prefixText, familyNumber === 4 ? IPV4_BITS : IPV6_BITS)

  const mapped = familyNumber === 6 ? mappedIPv4(address) : undefined
  if (mapped !== undefined && (prefixText === null || prefix >= MAPPED_PREFIX)) {
    return {
      address: mapped,
      family: 'ipv4',
      prefix: prefixText === null ? IPV4_BITS : prefix - MAPPED_PREFIX,
    }
  }

  return { address, family, prefix }
}

/**
 * Build the guard for one listener. An undefined list allows every address;
 * any configured list is compiled into one `net.BlockList` per family, and a
 * missing or malformed remote address is then denied.
 *
 * Separate lists are essential: a single list containing an IPv6 subnet makes
 * `check(address, 'ipv4')` map the IPv4 address back into IPv6 space, so a
 * broad IPv6 rule such as `::/0` would otherwise allow every IPv4 client.
 *
 * @param {readonly string[] | undefined} allow Validated entries, or undefined
 *   when the listener allows every address.
 * @returns {AllowGuard}
 * @throws {AllowRuleError} When an entry is invalid anyway, which would mean
 *   the configuration validation was bypassed.
 */
export function createAllowGuard(allow) {
  if (allow === undefined) return ALLOW_ALL
  if (!Array.isArray(allow)) throw new AllowRuleError('must be an array of addresses and CIDRs')

  const ipv4 = new BlockList()
  const ipv6 = new BlockList()
  for (const entry of allow) {
    const rule = parseAllowRule(entry)
    if (rule.family === 'ipv4') {
      ipv4.addSubnet(rule.address, rule.prefix, 'ipv4')
    } else {
      ipv6.addSubnet(rule.address, rule.prefix, 'ipv6')
    }
  }

  return {
    allows(remoteAddress) {
      const address = normaliseRemoteAddress(remoteAddress)
      if (address === null) return false

      const family = isIP(address)
      if (family === 0) return false

      try {
        // A normalised mapped remote is IPv4 here, so it can only ever match
        // the IPv4 rules; every rule in the IPv6 list is non-mapped.
        if (family === 4) return ipv4.check(address, 'ipv4')
        return ipv6.check(address, 'ipv6')
      } catch {
        // A malformed address that slipped past the parser is denied.
        return false
      }
    },
  }
}

/**
 * @param {string | null} text Prefix text after the slash, or null when the
 *   entry is a bare literal.
 * @param {number} bits Address width in bits.
 * @returns {number}
 * @throws {AllowRuleError} When the prefix is not an integer in range.
 */
function parsePrefix(text, bits) {
  if (text === null) return bits
  if (!PREFIX_PATTERN.test(text)) {
    throw new AllowRuleError(`prefix must be an integer between 0 and ${bits}`)
  }

  const prefix = Number.parseInt(text, 10)
  if (prefix > bits) {
    throw new AllowRuleError(`prefix must be an integer between 0 and ${bits}`)
  }
  return prefix
}

/**
 * Normalise a socket remote address for comparison. An IPv4-mapped IPv6
 * address becomes its IPv4 counterpart, and an IPv6 zone suffix, which only
 * scopes the interface, is dropped. A missing or unparseable value returns
 * null so the caller fails closed.
 *
 * @param {string | null | undefined} remoteAddress
 * @returns {string | null}
 */
function normaliseRemoteAddress(remoteAddress) {
  if (typeof remoteAddress !== 'string' || remoteAddress.length === 0) return null

  const zone = remoteAddress.indexOf('%')
  const literal = zone === -1 ? remoteAddress : remoteAddress.slice(0, zone)
  const family = isIP(literal)
  if (family === 4) return literal
  if (family !== 6) return null

  return mappedIPv4(literal) ?? literal
}

/**
 * The IPv4 address an IPv4-mapped IPv6 address carries, or undefined for any
 * other address.
 *
 * @param {string} address
 * @returns {string | undefined}
 */
function mappedIPv4(address) {
  const groups = expandIPv6(address)
  if (groups === undefined) return undefined

  const isMapped = groups.slice(0, 5).every((group) => group === '0000') && groups[5] === 'ffff'
  if (!isMapped) return undefined

  const high = Number.parseInt(groups[6], 16)
  const low = Number.parseInt(groups[7], 16)
  return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`
}

/**
 * Expand an IPv6 literal into eight zero-padded 16-bit groups. The embedded
 * IPv4 tail, when present, becomes two groups.
 *
 * @param {string} address Lowercase or uppercase IPv6 literal.
 * @returns {string[] | undefined} Undefined when the literal cannot be parsed.
 */
function expandIPv6(address) {
  let text = address.toLowerCase()

  const lastColon = text.lastIndexOf(':')
  if (lastColon === -1) return undefined

  const tail = text.slice(lastColon + 1)
  if (tail.includes('.')) {
    const parts = tail.split('.')
    if (parts.length !== 4) return undefined

    const octets = parts.map((part) => (/^[0-9]+$/.test(part) ? Number(part) : Number.NaN))
    if (octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) {
      return undefined
    }

    const high = (octets[0] << 8) | octets[1]
    const low = (octets[2] << 8) | octets[3]
    text = `${text.slice(0, lastColon + 1)}${high.toString(16)}:${low.toString(16)}`
  }

  const halves = text.split('::')
  if (halves.length > 2) return undefined

  const left = halves[0] === '' ? [] : halves[0].split(':')
  const right = halves.length === 2 && halves[1] !== '' ? halves[1].split(':') : []
  const missing = 8 - left.length - right.length
  if (missing < 0) return undefined
  // A `::` must stand for at least one group, and a full address needs none.
  if (halves.length === 1 && missing !== 0) return undefined
  if (halves.length === 2 && missing === 0) return undefined

  const groups = [...left, ...Array(missing).fill('0'), ...right]
  if (groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return undefined
  return groups.map((group) => group.padStart(4, '0'))
}
