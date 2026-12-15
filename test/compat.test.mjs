import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { CompatibilityError, probeCompatibility, TESTED_DSH_RANGE } from '../src/compat.js'

const TOKEN = 'known-test-token-compat-91c3'
const ORIGIN = 'http://127.0.0.1:53065'
const packageJson = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

/**
 * Build a context whose services can be overridden, including with
 * `undefined`, so a missing service can be tested without deleting a property.
 *
 * @param {{ webServer?: unknown, connection?: unknown, emit?: unknown }} [overrides]
 */
function createContext(overrides = {}) {
  return {
    webServer: {
      getOrigin: () => ORIGIN,
    },
    connection: {
      authenticatedUrl: (url) => `${url}/?token=${TOKEN}`,
    },
    ...overrides,
  }
}

/**
 * Build an event-seam context whose `webserver/entry-url` listener is supplied
 * by the test. The listener appends synchronously, as the Host token provider
 * does.
 *
 * @param {{ provide?: (entries: { label: string, url: string, open: boolean }[], baseUrl: string) => void }} [options]
 */
function createEventContext({ provide = () => {} } = {}) {
  /** @type {{ subject: unknown, event: string, baseUrl: string, entries: unknown[] }[]} */
  const calls = []
  const webServer = { getOrigin: () => ORIGIN }
  const ctx = {
    webServer,
    connection: {},
    emit(subject, event, baseUrl, entries) {
      calls.push({ subject, event, baseUrl, entries })
      provide(entries, baseUrl)
    },
  }
  return { ctx, calls, webServer }
}

/**
 * Assert that a probe call fails with the named error for `contract`, naming
 * the tested DSH range and never leaking the tokenised URL.
 *
 * @param {unknown} ctx
 * @param {string} contract
 */
function assertCompatibilityFailure(ctx, contract) {
  assert.throws(
    () => probeCompatibility(/** @type {any} */ (ctx)),
    (error) => {
      assert.ok(error instanceof CompatibilityError)
      assert.equal(error.name, 'CompatibilityError')
      assert.equal(error.contract, contract)
      assert.ok(
        error.message.includes(contract),
        `message "${error.message}" should name ${contract}`,
      )
      assert.ok(
        error.message.includes(TESTED_DSH_RANGE),
        `message "${error.message}" should name the tested range`,
      )
      assert.ok(!error.message.includes(TOKEN), 'the error must not carry the token')
      assert.ok(!error.message.includes('?token='), 'the error must not carry the tokenised URL')
      return true
    },
  )
}

/**
 * Assert that an asynchronous resolver call rejects with the named error for
 * `contract`, naming the tested DSH range and never leaking the tokenised URL.
 *
 * @param {Promise<unknown> | unknown} result
 * @param {string} contract
 */
async function assertCompatibilityRejection(result, contract) {
  await assert.rejects(Promise.resolve(result), (error) => {
    assert.ok(error instanceof CompatibilityError)
    assert.equal(error.name, 'CompatibilityError')
    assert.equal(error.contract, contract)
    assert.ok(
      error.message.includes(contract),
      `message "${error.message}" should name ${contract}`,
    )
    assert.ok(
      error.message.includes(TESTED_DSH_RANGE),
      `message "${error.message}" should name the tested range`,
    )
    assert.ok(!error.message.includes(TOKEN), 'the error must not carry the token')
    assert.ok(!error.message.includes('?token='), 'the error must not carry the tokenised URL')
    return true
  })
}

test('accepts a valid http origin and returns it', () => {
  const origin = 'http://127.0.0.1:53065'
  const contract = probeCompatibility(createContext({ webServer: { getOrigin: () => origin } }))
  assert.equal(contract.origin, origin)
  assert.equal(typeof contract.resolveEntryUrl, 'function')
  assert.equal(contract.resolveEntryUrl(), `${origin}/?token=${TOKEN}`)
  assert.ok(
    !JSON.stringify(contract).includes(TOKEN),
    'the returned contract must not carry the token',
  )
})

test('accepts a valid https origin', () => {
  const origin = 'https://127.0.0.1:53065'
  const contract = probeCompatibility(createContext({ webServer: { getOrigin: () => origin } }))
  assert.equal(contract.origin, origin)
  assert.equal(contract.resolveEntryUrl(), `${origin}/?token=${TOKEN}`)
})

test('fails when a service or method is missing', () => {
  const cases = [
    { overrides: { webServer: undefined }, contract: 'ctx.webServer.getOrigin' },
    { overrides: { webServer: {} }, contract: 'ctx.webServer.getOrigin' },
    {
      overrides: { webServer: { getOrigin: 'not a function' } },
      contract: 'ctx.webServer.getOrigin',
    },
    { overrides: { connection: undefined }, contract: 'ctx.connection.authenticatedUrl' },
    { overrides: { connection: {} }, contract: 'ctx.connection.authenticatedUrl' },
    {
      overrides: { connection: { authenticatedUrl: 42 } },
      contract: 'ctx.connection.authenticatedUrl',
    },
  ]

  for (const { overrides, contract } of cases) {
    assertCompatibilityFailure(createContext(overrides), contract)
  }
})

test('fails when getOrigin throws', () => {
  assertCompatibilityFailure(
    createContext({
      webServer: {
        getOrigin() {
          throw new Error('the Host refused')
        },
      },
    }),
    'ctx.webServer.getOrigin',
  )
})

test('fails when getOrigin returns an invalid or unsupported origin', () => {
  const cases = [
    'not a URL',
    '',
    'http:',
    'ftp://127.0.0.1:53065',
    'file:///tmp/dsh-portal',
    'ws://127.0.0.1:53065',
  ]

  for (const origin of cases) {
    assertCompatibilityFailure(
      createContext({ webServer: { getOrigin: () => origin } }),
      'ctx.webServer.getOrigin',
    )
  }
})

test('fails when authenticatedUrl throws without leaking the tokenised URL', () => {
  assertCompatibilityFailure(
    createContext({
      connection: {
        authenticatedUrl(url) {
          throw new Error(`${url}/?token=${TOKEN}`)
        },
      },
    }),
    'ctx.connection.authenticatedUrl',
  )
})

test('fails when authenticatedUrl returns no usable string', () => {
  for (const value of ['', 42, null, undefined]) {
    assertCompatibilityFailure(
      createContext({ connection: { authenticatedUrl: () => value } }),
      'ctx.connection.authenticatedUrl',
    )
  }
})

test('prefers the legacy authenticatedUrl when both seams exist', () => {
  let emitted = 0
  const ctx = createContext({
    emit() {
      emitted += 1
    },
  })

  const contract = probeCompatibility(ctx)

  assert.equal(contract.resolveEntryUrl(), `${ORIGIN}/?token=${TOKEN}`)
  assert.equal(emitted, 0, 'the event seam must not be consulted while the legacy method exists')
})

test('uses webserver/entry-url when authenticatedUrl is absent and prefers dsh web', async () => {
  const tokenised = `${ORIGIN}/?token=${TOKEN}`
  const { ctx, calls, webServer } = createEventContext({
    provide(entries, baseUrl) {
      entries.push({ label: 'other', url: `${baseUrl}/other`, open: true })
      entries.push({ label: 'dsh web', url: `${baseUrl}/?token=${TOKEN}`, open: true })
    },
  })

  const contract = probeCompatibility(ctx)

  assert.equal(contract.origin, ORIGIN)
  assert.equal(calls.length, 0, 'activation must not depend on the event being populated')
  assert.equal(await contract.resolveEntryUrl(), tokenised)
  assert.ok(calls.length >= 1, 'the event seam was not used')
  const [first] = calls
  assert.equal(first.subject, webServer, 'the WebServer must be the event subject')
  assert.equal(first.event, 'webserver/entry-url')
  assert.equal(first.baseUrl, ORIGIN)
  assert.ok(Array.isArray(first.entries), 'the event must receive an entries array')
  assert.ok(
    !JSON.stringify(contract).includes(TOKEN),
    'the returned contract must not carry the token',
  )
})

test('falls back to another non-empty entry when dsh web has no usable URL', async () => {
  const { ctx } = createEventContext({
    provide(entries, baseUrl) {
      entries.push({ label: 'dsh web', url: '', open: true })
      entries.push({ label: 'portal', url: `${baseUrl}/?token=${TOKEN}`, open: true })
    },
  })

  assert.equal(await probeCompatibility(ctx).resolveEntryUrl(), `${ORIGIN}/?token=${TOKEN}`)
})

test('fails at resolver call time when webserver/entry-url contributes no usable entry URL', async () => {
  const { ctx } = createEventContext()
  const contract = probeCompatibility(ctx)
  await assertCompatibilityRejection(contract.resolveEntryUrl(), 'webserver/entry-url')
})

test('waits for the loader and emits webserver/entry-url once more', async () => {
  let emits = 0
  let loaderCalls = 0
  const { ctx } = createEventContext({
    provide(entries, baseUrl) {
      emits += 1
      if (emits === 1) return
      entries.push({ label: 'dsh web', url: `${baseUrl}/?token=${TOKEN}`, open: true })
    },
  })
  ctx.get = (name) => {
    assert.equal(name, 'loader')
    return {
      async await() {
        loaderCalls += 1
        await Promise.resolve()
      },
    }
  }

  const contract = probeCompatibility(ctx)
  const pending = contract.resolveEntryUrl()
  assert.equal(typeof pending.then, 'function', 'the deferred resolver must return a promise')
  assert.equal(await pending, `${ORIGIN}/?token=${TOKEN}`)
  assert.equal(loaderCalls, 1)
  assert.equal(emits, 2)
})

test('fails when the webserver/entry-url emitter throws without leaking a tokenised URL', async () => {
  const { ctx } = createEventContext()
  ctx.emit = () => {
    throw new Error(`${ORIGIN}/?token=${TOKEN}`)
  }
  const contract = probeCompatibility(ctx)
  await assertCompatibilityRejection(contract.resolveEntryUrl(), 'webserver/entry-url')
})

test('names the range declared by package.json', () => {
  assert.equal(TESTED_DSH_RANGE, packageJson.engines.dsh)
})
