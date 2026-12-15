import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { connect } from 'node:net'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { apply } from '../src/index.js'

const TOKEN = 'known-config-route-test-token-5d6e7f'
const COOKIE = 'dsh_portal_session=sensitive-cookie-value'
const ORIGIN = 'http://127.0.0.1:9'
const certFile = fileURLToPath(new URL('./fixtures/test-only-cert.pem', import.meta.url))
const rotatedKeyFile = fileURLToPath(
  new URL('./fixtures/test-only-rotated-key.pem', import.meta.url),
)
const missingKeyFile = fileURLToPath(new URL('./fixtures/missing-key.pem', import.meta.url))

/**
 * A fake Host context with exact Fetch routes, an optional configuration
 * editor and an optional plugin entry. The origin and entry-URL seams are
 * stubbed so a non-empty activation and a save from an empty configuration can
 * both be exercised.
 *
 * @param {{
 *   withFetch?: boolean,
 *   asyncDispose?: boolean,
 *   origin?: string,
 *   originThrows?: boolean,
 *   withGet?: boolean,
 *   editor?: unknown,
 *   entry?: { options: { config?: Record<string, unknown> } },
 * }} [options]
 */
function createFakeContext({
  withFetch = true,
  asyncDispose = false,
  origin = ORIGIN,
  originThrows = false,
  withGet = true,
  editor,
  entry,
} = {}) {
  /** @type {{ name: string | undefined, dispose: () => void | Promise<void> }[]} */
  const effects = []
  /** @type {Record<string, unknown>[]} */
  const routes = []
  /** @type {Record<string, unknown>[]} */
  const disposedRoutes = []

  /** @type {Record<string, unknown>} */
  const ctx = {
    effects,
    routes,
    disposedRoutes,
    originCalls: 0,
    entryUrlCalls: 0,
    webServer: {
      getOrigin() {
        ctx.originCalls += 1
        if (originThrows) throw new Error('origin probe should not run')
        return origin
      },
    },
    connection: {
      authenticatedUrl(url) {
        ctx.entryUrlCalls += 1
        return `${url}/?token=${TOKEN}`
      },
    },
    /**
     * @param {() => () => void} callback
     * @param {string} [name]
     */
    effect(callback, name) {
      const dispose = callback()
      effects.push({ name, dispose })
      return dispose
    },
  }

  if (withGet) {
    /**
     * @param {string} name
     * @returns {unknown}
     */
    ctx.get = (name) => (name === 'configEditor' ? editor : undefined)
  }

  if (entry !== undefined) ctx.fiber = { entry }

  if (withFetch) {
    ctx.connection = {
      .../** @type {object} */ (ctx.connection),
      fetch: {
        /** @param {Record<string, unknown>} route */
        register(route) {
          routes.push(route)
          if (asyncDispose) {
            return () =>
              Promise.resolve().then(() => {
                disposedRoutes.push(route)
              })
          }
          return () => {
            disposedRoutes.push(route)
          }
        },
      },
    }
  }

  return ctx
}

/**
 * A plugin entry whose effective raw config is `config`.
 *
 * @param {Record<string, unknown>} config
 */
function createEntry(config) {
  return {
    options: { id: 'dsh-portal', name: '@lucasholik/dsh-portal', config },
  }
}

/**
 * A fake configuration editor that records calls, applies the change function
 * to the entry's current config and stores the result on the entry. An optional
 * error models an editor refusal, and `beforeChange` models a concurrent writer
 * that lands after the adapter's first baseline check.
 *
 * @param {{ error?: Error, beforeChange?: (entry: { options: { config?: Record<string, unknown> } }) => void }} [options]
 */
function createFakeEditor({ error, beforeChange } = {}) {
  const editor = {
    calls: 0,
    /**
     * @param {{ options: { config?: Record<string, unknown> } }} entry
     * @param {(current: Record<string, unknown>) => Record<string, unknown>} change
     */
    async edit(entry, change) {
      editor.calls += 1
      if (error !== undefined) throw error
      beforeChange?.(entry)
      const next = change(structuredClone(entry.options.config ?? {}))
      entry.options.config = next
    },
  }
  return editor
}

/**
 * Reserve one loopback port and release it for the plugin to bind.
 *
 * @returns {Promise<number>}
 */
async function freePort() {
  const probe = createServer()
  await new Promise((resolve, reject) => {
    probe.once('error', reject)
    probe.listen({ host: '127.0.0.1', port: 0 }, resolve)
  })
  const address = /** @type {import('node:net').AddressInfo} */ (probe.address())
  await new Promise((resolve) => probe.close(resolve))
  return address.port
}

/**
 * @param {{ effects: { dispose: () => void | Promise<void> }[] }} ctx
 */
async function disposeEffects(ctx) {
  for (const effect of ctx.effects.splice(0).reverse()) await effect.dispose()
}

/**
 * @param {{ routes: Record<string, unknown>[] }} ctx
 * @returns {Record<string, unknown>}
 */
function configRoute(ctx) {
  const route = ctx.routes.find((candidate) => candidate.path === '/api/dsh-portal/config')
  assert.ok(route, 'the configuration route was not registered')
  return route
}

/**
 * @param {Record<string, unknown>} route
 * @param {{ method?: string, body?: unknown, headers?: Record<string, string> }} [options]
 * @returns {Promise<Response>}
 */
function sendConfig(route, { method = 'GET', body, headers } = {}) {
  /** @type {Record<string, string>} */
  const requestHeaders = headers ?? { 'content-type': 'application/json' }
  const init = { method, headers: requestHeaders }
  if (body !== undefined) init.body = typeof body === 'string' ? body : JSON.stringify(body)
  return /** @type {(request: Request) => Promise<Response>} */ (route.fetch)(
    new Request('http://127.0.0.1/api/dsh-portal/config', init),
  )
}

/**
 * @param {Response} response
 * @returns {Promise<{ status: number, headers: Headers, body: any }>}
 */
async function readResponse(response) {
  return {
    status: response.status,
    headers: response.headers,
    body: await response.json(),
  }
}

/**
 * Wait until a connection to `port` is refused.
 *
 * @param {number} port
 */
async function expectRefused(port) {
  const deadline = Date.now() + 1000
  while (Date.now() < deadline) {
    const connected = await new Promise((resolve) => {
      const socket = connect({ host: '127.0.0.1', port })
      socket.once('connect', () => {
        socket.destroy()
        resolve(true)
      })
      socket.once('error', () => resolve(false))
    })
    if (!connected) return
    await delay(10)
  }
  assert.fail(`expected connections to port ${port} to be refused`)
}

test('registers the configuration route beside the status route and answers GET', async () => {
  const port = await freePort()
  const listener = { address: '127.0.0.1', port, allow: ['127.0.0.1'] }
  const entry = createEntry({ listeners: [listener] })
  const ctx = createFakeContext({ editor: createFakeEditor(), entry })

  apply(ctx, { listeners: [listener] })

  try {
    assert.equal(ctx.effects.length, 1)
    assert.deepEqual(
      ctx.routes.map((route) => route.path),
      ['/api/dsh-portal/status', '/api/dsh-portal/config'],
    )

    const route = configRoute(ctx)
    assert.deepEqual(route.methods, ['GET', 'POST'])
    assert.equal(route.requestBody, 'buffered')

    const response = await sendConfig(route)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('cache-control'), 'no-store')

    const body = await response.json()
    assert.deepEqual(body, { listeners: [listener], canEdit: true })
    assert.equal(
      response.headers.get('content-type'),
      'application/json',
      'the response should be JSON',
    )

    const text = JSON.stringify(body)
    assert.ok(!text.includes(TOKEN), 'the configuration body must not carry the token')
    assert.ok(!/cookie/i.test(text), 'the configuration body must not carry a cookie')
    assert.ok(!text.includes('-----BEGIN'), 'the configuration body must not carry PEM material')
    assert.ok(!/\n\s+at /.test(text), 'the configuration body must not carry a stack trace')
  } finally {
    await disposeEffects(ctx)
  }
})

test('reports distinct read-only reasons when the editor or the plugin entry is missing', async () => {
  const entry = createEntry({ listeners: [] })
  const editor = createFakeEditor()
  const cases = [
    {
      name: 'missing editor',
      options: { entry },
      reason: 'missing-editor',
      message: /configuration editor/,
    },
    {
      name: 'missing entry',
      options: { editor },
      reason: 'missing-entry',
      message: /plugin entry/,
    },
    {
      name: 'missing both',
      options: {},
      reason: 'missing-editor',
      message: /configuration editor/,
    },
  ]

  for (const testCase of cases) {
    const ctx = createFakeContext(
      /** @type {Parameters<typeof createFakeContext>[0]} */ (testCase.options),
    )

    apply(ctx, { listeners: [] })

    try {
      const route = configRoute(ctx)
      const read = await readResponse(await sendConfig(route))
      assert.equal(read.status, 200, testCase.name)
      assert.equal(read.body.canEdit, false, testCase.name)
      assert.equal(read.body.reason, testCase.reason, testCase.name)
      assert.deepEqual(read.body.listeners, [], testCase.name)

      const saved = await readResponse(
        await sendConfig(route, {
          method: 'POST',
          body: { listeners: [{ address: '127.0.0.1', port: 3088 }], base: [] },
        }),
      )
      assert.equal(saved.status, 503, testCase.name)
      assert.equal(saved.body.error.code, 'unavailable', testCase.name)
      assert.match(saved.body.error.message, testCase.message, testCase.name)
      assert.equal(editor.calls, 0, testCase.name)
    } finally {
      await disposeEffects(ctx)
    }
  }
})

test('refuses malformed JSON, a wrong content type, an unsupported method and an oversized body', async () => {
  const entry = createEntry({ listeners: [] })
  const editor = createFakeEditor()
  const ctx = createFakeContext({ editor, entry })

  apply(ctx, { listeners: [] })

  try {
    const route = configRoute(ctx)
    const cases = [
      {
        name: 'malformed JSON',
        response: await sendConfig(route, { method: 'POST', body: '{' }),
        status: 400,
        code: 'invalid-json',
      },
      {
        name: 'wrong content type',
        response: await sendConfig(route, {
          method: 'POST',
          body: { listeners: [], base: [] },
          headers: { 'content-type': 'text/plain' },
        }),
        status: 415,
        code: 'unsupported-media-type',
      },
      {
        name: 'unsupported method',
        response: await sendConfig(route, { method: 'DELETE' }),
        status: 405,
        code: 'method-not-allowed',
      },
      {
        name: 'oversized body',
        response: await sendConfig(route, {
          method: 'POST',
          body: {
            listeners: [],
            base: [],
            padding: 'x'.repeat(70 * 1024),
          },
        }),
        status: 413,
        code: 'payload-too-large',
      },
      {
        name: 'missing listeners',
        response: await sendConfig(route, { method: 'POST', body: { base: [] } }),
        status: 400,
        code: 'invalid-config',
      },
      {
        name: 'missing baseline',
        response: await sendConfig(route, { method: 'POST', body: { listeners: [] } }),
        status: 400,
        code: 'invalid-request',
      },
    ]

    for (const testCase of cases) {
      const read = await readResponse(testCase.response)
      assert.equal(read.status, testCase.status, testCase.name)
      assert.equal(read.body.error.code, testCase.code, testCase.name)
      assert.equal(read.headers.get('cache-control'), 'no-store', testCase.name)
      assert.ok(!JSON.stringify(read.body).includes(TOKEN), testCase.name)
    }

    const methodResponse = cases.find((testCase) => testCase.name === 'unsupported method').response
    assert.equal(methodResponse.headers.get('allow'), 'GET, POST')
    assert.equal(editor.calls, 0)
  } finally {
    await disposeEffects(ctx)
  }
})

test('saves through configEditor.edit, preserves other fields and replaces only listeners', async () => {
  const port = await freePort()
  const oldListener = { address: '127.0.0.1', port }
  const newListener = { address: '127.0.0.1', port: port === 3089 ? 3090 : 3089 }
  const entry = createEntry({
    listeners: [oldListener],
    custom: { keep: true },
    another: 'value',
  })
  const editor = createFakeEditor()
  const ctx = createFakeContext({ editor, entry })

  apply(ctx, { listeners: [oldListener] })

  try {
    const route = configRoute(ctx)
    const read = await readResponse(
      await sendConfig(route, {
        method: 'POST',
        body: { listeners: [newListener], base: [oldListener] },
      }),
    )

    assert.equal(read.status, 200)
    assert.equal(read.headers.get('cache-control'), 'no-store')
    assert.deepEqual(read.body, { saved: true, listeners: [newListener] })
    assert.equal(editor.calls, 1)
    assert.deepEqual(entry.options.config, {
      listeners: [newListener],
      custom: { keep: true },
      another: 'value',
    })
  } finally {
    await disposeEffects(ctx)
  }
})

test('rejects invalid candidates with field errors and never calls the editor', async () => {
  const entry = createEntry({ listeners: [] })
  const editor = createFakeEditor()
  const ctx = createFakeContext({ editor, entry })

  apply(ctx, { listeners: [] })

  try {
    const route = configRoute(ctx)
    const cases = [
      {
        name: 'address',
        listener: { address: '0.0.0.0', port: 3088 },
        field: 'listeners[0].address',
      },
      {
        name: 'port',
        listener: { address: '127.0.0.1', port: 0 },
        field: 'listeners[0].port',
      },
      {
        name: 'empty allowlist',
        listener: { address: '127.0.0.1', port: 3088, allow: [] },
        field: 'listeners[0].allow',
      },
      {
        name: 'allowlist entry',
        listener: { address: '127.0.0.1', port: 3088, allow: ['localhost'] },
        field: 'listeners[0].allow[0]',
      },
      {
        name: 'duplicate endpoint',
        listener: [
          { address: '127.0.0.1', port: 3088 },
          { address: '127.0.0.1', port: 3088 },
        ],
        field: 'listeners[1]',
      },
      {
        name: 'incomplete TLS pair',
        listener: { address: '127.0.0.1', port: 3088, tls: { certFile } },
        field: 'listeners[0].tls.keyFile',
      },
      {
        name: 'missing TLS key file',
        listener: {
          address: '127.0.0.1',
          port: 3088,
          tls: { certFile, keyFile: missingKeyFile },
        },
        field: 'listeners[0].tls.keyFile',
      },
      {
        name: 'mismatched TLS pair',
        listener: {
          address: '127.0.0.1',
          port: 3088,
          tls: { certFile, keyFile: rotatedKeyFile },
        },
        field: 'listeners[0].tls',
      },
      {
        name: 'self proxy',
        listener: { address: '127.0.0.1', port: 9 },
        field: 'listeners[0]',
      },
    ]

    for (const testCase of cases) {
      const listeners = Array.isArray(testCase.listener) ? testCase.listener : [testCase.listener]
      const read = await readResponse(
        await sendConfig(route, { method: 'POST', body: { listeners, base: [] } }),
      )

      assert.equal(read.status, 400, testCase.name)
      assert.equal(read.body.error.code, 'invalid-config', testCase.name)
      assert.ok(
        Object.hasOwn(read.body.error.fields ?? {}, testCase.field),
        `${testCase.name} should key the error by ${testCase.field}`,
      )
      assert.ok(
        typeof read.body.error.fields[testCase.field] === 'string',
        `${testCase.name} should include a message for ${testCase.field}`,
      )
      assert.equal(editor.calls, 0, testCase.name)
    }
  } finally {
    await disposeEffects(ctx)
  }
})

test('refuses a stale baseline and a concurrent change', async () => {
  const listener = { address: '127.0.0.1', port: 3088 }
  const other = { address: '127.0.0.1', port: 3089 }

  // A baseline that never matched the loaded configuration is refused before
  // the editor is called.
  {
    const entry = createEntry({ listeners: [] })
    const editor = createFakeEditor()
    const ctx = createFakeContext({ editor, entry })
    apply(ctx, { listeners: [] })
    try {
      const read = await readResponse(
        await sendConfig(configRoute(ctx), {
          method: 'POST',
          body: { listeners: [listener], base: [other] },
        }),
      )
      assert.equal(read.status, 409)
      assert.equal(read.body.error.code, 'conflict')
      assert.equal(editor.calls, 0)
    } finally {
      await disposeEffects(ctx)
    }
  }

  // A concurrent write that already reached the entry is refused before the
  // editor is called.
  {
    const entry = createEntry({ listeners: [] })
    const editor = createFakeEditor()
    const ctx = createFakeContext({ editor, entry })
    apply(ctx, { listeners: [] })
    entry.options.config = { listeners: [other] }
    try {
      const read = await readResponse(
        await sendConfig(configRoute(ctx), {
          method: 'POST',
          body: { listeners: [listener], base: [] },
        }),
      )
      assert.equal(read.status, 409)
      assert.equal(read.body.error.code, 'conflict')
      assert.equal(editor.calls, 0)
    } finally {
      await disposeEffects(ctx)
    }
  }

  // A concurrent write that lands inside configEditor.edit is caught by the
  // change function's own baseline check.
  {
    const entry = createEntry({ listeners: [] })
    const editor = createFakeEditor({
      beforeChange(currentEntry) {
        currentEntry.options.config = { listeners: [other] }
      },
    })
    const ctx = createFakeContext({ editor, entry })
    apply(ctx, { listeners: [] })
    try {
      const read = await readResponse(
        await sendConfig(configRoute(ctx), {
          method: 'POST',
          body: { listeners: [listener], base: [] },
        }),
      )
      assert.equal(read.status, 409)
      assert.equal(read.body.error.code, 'conflict')
      assert.equal(editor.calls, 1)
    } finally {
      await disposeEffects(ctx)
    }
  }
})

test('a no-op candidate does not call the editor', async () => {
  const port = await freePort()
  const listener = { address: '127.0.0.1', port }
  const entry = createEntry({ listeners: [listener] })
  const editor = createFakeEditor()
  const ctx = createFakeContext({ editor, entry })

  apply(ctx, { listeners: [listener] })

  try {
    const read = await readResponse(
      await sendConfig(configRoute(ctx), {
        method: 'POST',
        body: { listeners: [listener], base: [listener] },
      }),
    )
    assert.equal(read.status, 200)
    assert.deepEqual(read.body, { saved: true, listeners: [listener] })
    assert.equal(editor.calls, 0, 'an unchanged listener list must not restart the plugin')
  } finally {
    await disposeEffects(ctx)
  }
})

test('maps an override, a vanished entry and an activation failure to safe errors', async () => {
  const listener = { address: '127.0.0.1', port: 3088 }
  const cases = [
    {
      name: 'override',
      error: new Error(
        'Configuration for "dsh-portal" is overridden by a home patch or command-line overlay',
      ),
      status: 409,
      code: 'overridden',
      message: /overridden/,
    },
    {
      name: 'vanished entry',
      error: new Error('Configuration entry is no longer available'),
      status: 409,
      code: 'conflict',
      message: /changed|reload/,
    },
    {
      name: 'activation failure',
      error: new Error(`listener exploded with ${TOKEN} ${COOKIE} -----BEGIN PRIVATE KEY-----`),
      status: 422,
      code: 'activation-failed',
      message: /could not activate/,
    },
  ]

  for (const testCase of cases) {
    const entry = createEntry({ listeners: [] })
    const editor = createFakeEditor({ error: testCase.error })
    const ctx = createFakeContext({ editor, entry })
    apply(ctx, { listeners: [] })
    try {
      const response = await sendConfig(configRoute(ctx), {
        method: 'POST',
        body: { listeners: [listener], base: [] },
      })
      const read = await readResponse(response)
      const text = JSON.stringify(read.body)

      assert.equal(read.status, testCase.status, testCase.name)
      assert.equal(read.body.error.code, testCase.code, testCase.name)
      assert.match(read.body.error.message, testCase.message, testCase.name)
      assert.ok(!text.includes(TOKEN), testCase.name)
      assert.ok(!text.includes(COOKIE), testCase.name)
      assert.ok(!text.includes('-----BEGIN'), testCase.name)
      assert.ok(!text.includes('PRIVATE KEY'), testCase.name)
      assert.ok(!/\n\s+at /.test(text), testCase.name)
      assert.equal(editor.calls, 1, testCase.name)
    } finally {
      await disposeEffects(ctx)
    }
  }
})

test('an empty configuration registers both routes without probing and checks the Host on save', async () => {
  const entry = createEntry({ listeners: [] })
  const editor = createFakeEditor()
  const ctx = createFakeContext({ editor, entry, originThrows: true })

  apply(ctx, {})

  try {
    assert.equal(ctx.effects.length, 1)
    assert.deepEqual(
      ctx.routes.map((route) => route.path),
      ['/api/dsh-portal/status', '/api/dsh-portal/config'],
    )
    assert.equal(ctx.originCalls, 0, 'an empty activation must not probe the origin')
    assert.equal(ctx.entryUrlCalls, 0, 'an empty activation must not probe the entry URL')

    const read = await readResponse(await sendConfig(configRoute(ctx)))
    assert.deepEqual(read.body, { listeners: [], canEdit: true })

    const saved = await readResponse(
      await sendConfig(configRoute(ctx), {
        method: 'POST',
        body: { listeners: [{ address: '127.0.0.1', port: 3088 }], base: [] },
      }),
    )
    assert.equal(saved.status, 422)
    assert.equal(saved.body.error.code, 'activation-failed')
    assert.equal(editor.calls, 0, 'the structural check must run before the editor is called')
    assert.equal(ctx.originCalls, 1)
  } finally {
    await disposeEffects(ctx)
  }
})

test('saves the first listener from an empty configuration after the structural check', async () => {
  const listener = { address: '127.0.0.1', port: 3089 }
  const entry = createEntry({ listeners: [], keep: true })
  const editor = createFakeEditor()
  const ctx = createFakeContext({ editor, entry })

  apply(ctx, {})

  try {
    assert.equal(ctx.originCalls, 0)
    assert.equal(ctx.entryUrlCalls, 0)

    const read = await readResponse(
      await sendConfig(configRoute(ctx), {
        method: 'POST',
        body: { listeners: [listener], base: [] },
      }),
    )
    assert.equal(read.status, 200)
    assert.deepEqual(read.body, { saved: true, listeners: [listener] })
    assert.equal(ctx.originCalls, 1)
    assert.equal(ctx.entryUrlCalls, 1)
    assert.equal(editor.calls, 1)
    assert.deepEqual(entry.options.config, { listeners: [listener], keep: true })
  } finally {
    await disposeEffects(ctx)
  }
})

test('disposes both routes, awaits asynchronous disposers and closes the listener', async () => {
  const port = await freePort()
  const listener = { address: '127.0.0.1', port }
  const entry = createEntry({ listeners: [listener] })
  const ctx = createFakeContext({
    editor: createFakeEditor(),
    entry,
    asyncDispose: true,
  })

  apply(ctx, { listeners: [listener] })

  try {
    assert.equal(ctx.routes.length, 2)
    const disposal = ctx.effects[0].dispose()
    assert.equal(typeof disposal?.then, 'function', 'disposal should return a promise')
    assert.deepEqual(
      ctx.disposedRoutes,
      [],
      'the routes must not be reported disposed before their promises settle',
    )

    const repeated = ctx.effects[0].dispose()
    assert.equal(repeated, disposal, 'repeated disposal must reuse the same promise')

    await disposal
    assert.deepEqual(ctx.disposedRoutes, ctx.routes)
    await expectRefused(port)
  } finally {
    await disposeEffects(ctx)
  }
})

test('does not register the configuration route or an effect without the Fetch seam', () => {
  const entry = createEntry({ listeners: [] })
  const ctx = createFakeContext({ editor: createFakeEditor(), entry, withFetch: false })

  apply(ctx, {})

  assert.deepEqual(ctx.effects, [])
  assert.deepEqual(ctx.routes, [])
})

test('the configuration adapter never touches the profile patch file', () => {
  const editorSource = readFileSync(new URL('../src/editor.js', import.meta.url), 'utf8')
  const indexSource = readFileSync(new URL('../src/index.js', import.meta.url), 'utf8')

  assert.doesNotMatch(editorSource, /cordis\.patch\.yml/)
  assert.doesNotMatch(editorSource, /node:fs/)
  assert.doesNotMatch(indexSource, /cordis\.patch\.yml/)
})
