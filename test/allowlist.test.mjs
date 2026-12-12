import assert from 'node:assert/strict'
import test from 'node:test'
import { AllowRuleError, createAllowGuard, parseAllowRule } from '../src/allowlist.js'

/**
 * @param {unknown} value
 * @returns {AllowRuleError}
 */
function expectRuleError(value) {
  let thrown
  try {
    parseAllowRule(value)
  } catch (error) {
    thrown = error
  }

  assert.ok(thrown, `expected parseAllowRule(${JSON.stringify(value)}) to throw`)
  assert.ok(
    thrown instanceof AllowRuleError,
    `expected AllowRuleError, got ${thrown.constructor.name}`,
  )
  return thrown
}

test('parses IPv4 and IPv6 literals and CIDRs', () => {
  assert.deepEqual(parseAllowRule('100.101.102.103'), {
    address: '100.101.102.103',
    family: 'ipv4',
    prefix: 32,
  })
  assert.deepEqual(parseAllowRule('100.64.0.0/10'), {
    address: '100.64.0.0',
    family: 'ipv4',
    prefix: 10,
  })
  assert.deepEqual(parseAllowRule('0.0.0.0/0'), {
    address: '0.0.0.0',
    family: 'ipv4',
    prefix: 0,
  })
  assert.deepEqual(parseAllowRule('fd7a:115c:a1e0::1'), {
    address: 'fd7a:115c:a1e0::1',
    family: 'ipv6',
    prefix: 128,
  })
  assert.deepEqual(parseAllowRule('fd7a:115c:a1e0::/48'), {
    address: 'fd7a:115c:a1e0::',
    family: 'ipv6',
    prefix: 48,
  })
})

test('normalises an IPv4-mapped IPv6 rule to the IPv4 address it carries', () => {
  assert.deepEqual(parseAllowRule('::ffff:100.101.102.103'), {
    address: '100.101.102.103',
    family: 'ipv4',
    prefix: 32,
  })
  assert.deepEqual(parseAllowRule('::ffff:6465:6667'), {
    address: '100.101.102.103',
    family: 'ipv4',
    prefix: 32,
  })
  assert.deepEqual(parseAllowRule('::ffff:100.64.0.0/106'), {
    address: '100.64.0.0',
    family: 'ipv4',
    prefix: 10,
  })

  // A prefix shorter than the mapped tail also covers ordinary IPv6 space, so
  // it stays in the IPv6 family.
  assert.deepEqual(parseAllowRule('::ffff:0:0/95'), {
    address: '::ffff:0:0',
    family: 'ipv6',
    prefix: 95,
  })
})

test('rejects hostnames, zones, malformed prefixes and non-strings', () => {
  const cases = [
    'localhost',
    'example.com',
    'fe80::1%en0',
    '127.0.0.1%en0',
    'fe80::1%en0/64',
    '100.64.0.0/33',
    '::/129',
    '10.0.0.0/-1',
    '10.0.0.0/abc',
    '10.0.0.0/',
    '10.0.0.0/08',
    '10.0.0.0/1/2',
    '10.0.0.0 /8',
    '',
    '[::1]',
    42,
    null,
    undefined,
    {},
    [],
  ]

  for (const value of cases) {
    expectRuleError(value)
  }
})

test('allows exact addresses and CIDR ranges in both families', () => {
  const guard = createAllowGuard([
    '100.101.102.103',
    '10.0.0.0/8',
    'fd7a:115c:a1e0::1',
    '2001:db8::/32',
  ])

  assert.equal(guard.allows('100.101.102.103'), true)
  assert.equal(guard.allows('10.20.30.40'), true)
  assert.equal(guard.allows('fd7a:115c:a1e0::1'), true)
  assert.equal(guard.allows('2001:db8:1::1'), true)

  assert.equal(guard.allows('100.101.102.104'), false)
  assert.equal(guard.allows('11.0.0.1'), false)
  assert.equal(guard.allows('fd7a:115c:a1e0::2'), false)
  assert.equal(guard.allows('2001:db9::1'), false)
})

test('matches the edges of a CIDR and not the neighbouring network', () => {
  const guard = createAllowGuard(['100.64.0.0/10'])

  assert.equal(guard.allows('100.64.0.0'), true)
  assert.equal(guard.allows('100.127.255.255'), true)
  assert.equal(guard.allows('100.63.255.255'), false)
  assert.equal(guard.allows('100.128.0.0'), false)
})

test('normalises an IPv4-mapped remote address to IPv4', () => {
  const guard = createAllowGuard(['100.101.102.103'])

  assert.equal(guard.allows('::ffff:100.101.102.103'), true)
  assert.equal(guard.allows('::ffff:6465:6667'), true)
  assert.equal(guard.allows('::ffff:100.101.102.104'), false)
})

test('a mapped remote address matches an IPv4 rule but no IPv6 rule', () => {
  const ipv4Only = createAllowGuard(['100.101.102.103'])
  const ipv6Only = createAllowGuard(['fd7a:115c:a1e0::/48'])

  assert.equal(ipv4Only.allows('::ffff:100.101.102.103'), true)
  assert.equal(ipv6Only.allows('fd7a:115c:a1e0::1'), true)
  assert.equal(ipv6Only.allows('::ffff:100.101.102.103'), false)
})

test('a broad IPv6 rule does not allow an IPv4 or mapped remote', () => {
  const guard = createAllowGuard(['::/0'])

  assert.equal(guard.allows('::1'), true)
  assert.equal(guard.allows('2001:db8::1'), true)
  assert.equal(guard.allows('127.0.0.1'), false)
  assert.equal(guard.allows('203.0.113.9'), false)
  assert.equal(guard.allows('::ffff:127.0.0.1'), false)
  assert.equal(guard.allows('::ffff:203.0.113.9'), false)
})

test('a mapped-space IPv6 rule does not match a normalised IPv4 remote', () => {
  // A /95 covers the whole mapped IPv4 tail and part of the surrounding IPv6
  // space, so it stays an IPv6 rule and can never reach a normalised IPv4
  // client.
  const guard = createAllowGuard(['::ffff:0:0/95'])

  assert.equal(guard.allows('::fffe:1:2'), true)
  assert.equal(guard.allows('127.0.0.1'), false)
  assert.equal(guard.allows('::ffff:127.0.0.1'), false)
})

test('a mapped rule with a shorter prefix does not match an IPv4 remote', () => {
  const guard = createAllowGuard(['::ffff:0:0/80'])

  // The rule covers ordinary IPv6 addresses, including compressed ones, but
  // it stays in the IPv6 family and cannot reach a normalised IPv4 client.
  assert.equal(guard.allows('::1'), true)
  assert.equal(guard.allows('127.0.0.1'), false)
  assert.equal(guard.allows('::ffff:127.0.0.1'), false)
})

test('a broad IPv4 rule does not allow a genuine IPv6 remote', () => {
  const guard = createAllowGuard(['0.0.0.0/0'])

  assert.equal(guard.allows('127.0.0.1'), true)
  assert.equal(guard.allows('::ffff:127.0.0.1'), true)
  assert.equal(guard.allows('::1'), false)
  assert.equal(guard.allows('fd7a:115c:a1e0::1'), false)
})

test('keeps IPv4 and IPv6 rules in one configured list separate', () => {
  const guard = createAllowGuard(['100.101.102.103', 'fd7a:115c:a1e0::/48'])

  assert.equal(guard.allows('100.101.102.103'), true)
  assert.equal(guard.allows('fd7a:115c:a1e0::1'), true)
  assert.equal(guard.allows('::ffff:100.101.102.103'), true)
  assert.equal(guard.allows('100.101.102.104'), false)
  assert.equal(guard.allows('fd7a:115c:a1e1::1'), false)
})

test('matches a zoned IPv6 remote by its address and drops the zone', () => {
  const guard = createAllowGuard(['fe80::1'])

  assert.equal(guard.allows('fe80::1%en0'), true)
  assert.equal(guard.allows('fe80::2%en0'), false)
})

test('denies a missing or malformed remote address when a list is configured', () => {
  const guard = createAllowGuard(['127.0.0.1'])

  for (const remote of [undefined, null, '', 'not-an-ip', '127.0.0.1:3088', '::ffff:not-an-ip']) {
    assert.equal(guard.allows(remote), false, `expected ${String(remote)} to be denied`)
  }
})

test('denies every address when an empty list is compiled directly', () => {
  const guard = createAllowGuard([])

  assert.equal(guard.allows('127.0.0.1'), false)
  assert.equal(guard.allows('::1'), false)
})

test('allows every address, including a missing one, when no list is configured', () => {
  const guard = createAllowGuard(undefined)

  for (const remote of ['127.0.0.1', '::1', '203.0.113.9', undefined]) {
    assert.equal(guard.allows(remote), true, `expected ${String(remote)} to be allowed`)
  }
})
