import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const source = readFileSync(new URL('../src/client.js', import.meta.url), 'utf8')

/**
 * @typedef {object} FakeElement
 * @property {unknown} type
 * @property {Record<string, unknown>} props
 * @property {unknown[]} children
 */

/**
 * @typedef {object} FakeDefinition
 * @property {string} id
 * @property {(require: (specifier: string) => unknown) => unknown} factory
 */

/** @type {FakeDefinition[] | null} */
let definitionsCache = null

/**
 * Evaluate the classic script once with a minimal module loader and reuse the
 * captured definition afterwards. The script is import-cached, so it must be
 * loaded before any other test replaces `window` or the global fetch.
 *
 * @returns {Promise<FakeDefinition[]>}
 */
async function loadClient() {
  if (definitionsCache !== null) return definitionsCache

  /** @type {FakeDefinition[]} */
  const definitions = []
  const originalWindow = globalThis.window

  globalThis.window = /** @type {Window & typeof globalThis} */ (
    /** @type {unknown} */ ({
      __ModuleLoader__: {
        /** @param {FakeDefinition} definition */
        load(definition) {
          definitions.push(definition)
        },
      },
    })
  )

  try {
    await import('../src/client.js')
  } finally {
    if (originalWindow === undefined) {
      delete globalThis.window
    } else {
      globalThis.window = originalWindow
    }
  }

  definitionsCache = definitions
  return definitions
}

/**
 * @param {unknown} type
 * @param {Record<string, unknown> | null} props
 * @param {...unknown} children
 * @returns {FakeElement}
 */
function createElement(type, props, ...children) {
  return { type, props: props ?? {}, children }
}

/**
 * A minimal synchronous React hook runtime. It supports the three hooks the
 * panel uses, renders function components to plain objects and lets the tests
 * inspect the tree without a browser or a real renderer.
 */
function createRenderer() {
  /** @type {Map<Function, { hooks: any[], index: number, unmounted: boolean }>} */
  const instances = new Map()
  /** @type {{ hook: any, callback: () => (() => void) | void }[]} */
  const queued = []
  /** @type {{ Component: Function, props: Record<string, unknown>, tree: unknown }[]} */
  const roots = []
  /** @type {any} */
  let current = null
  let scheduled = false

  /** @returns {any} */
  function requireCurrent() {
    if (current === null) throw new Error('a hook was called outside a component render')
    return current
  }

  const react = {
    createElement,
    /**
     * @param {unknown | (() => unknown)} initial
     * @returns {[unknown, (next: unknown) => void]}
     */
    useState(initial) {
      const instance = requireCurrent()
      const index = instance.index++
      if (!(index in instance.hooks)) {
        instance.hooks[index] =
          typeof initial === 'function' ? /** @type {() => unknown} */ (initial)() : initial
      }
      const set = (next) => {
        const value = typeof next === 'function' ? next(instance.hooks[index]) : next
        if (value === instance.hooks[index]) return
        instance.hooks[index] = value
        if (!instance.unmounted) schedule()
      }
      return [instance.hooks[index], set]
    },
    /**
     * @param {unknown} initial
     * @returns {{ current: unknown }}
     */
    useRef(initial) {
      const instance = requireCurrent()
      const index = instance.index++
      if (!(index in instance.hooks)) instance.hooks[index] = { current: initial }
      return instance.hooks[index]
    },
    /**
     * @param {() => (() => void) | void} callback
     * @param {unknown[]} [deps]
     */
    useEffect(callback, deps) {
      const instance = requireCurrent()
      const index = instance.index++
      const previous = instance.hooks[index]
      const changed =
        previous === undefined ||
        deps === undefined ||
        previous.deps === undefined ||
        deps.some((dep, position) => dep !== previous.deps[position])
      if (!changed) return
      const hook = { deps, cleanup: previous?.cleanup }
      instance.hooks[index] = hook
      queued.push({ hook, callback })
    },
  }

  /**
   * @param {unknown} node
   * @returns {any}
   */
  function renderNode(node) {
    if (node === null || node === undefined || typeof node === 'boolean') return null
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(renderNode)

    const element = /** @type {FakeElement} */ (node)
    if (typeof element.type === 'function') {
      let instance = instances.get(element.type)
      if (instance === undefined) {
        instance = { hooks: [], index: 0, unmounted: false }
        instances.set(element.type, instance)
      }
      const outer = current
      current = instance
      instance.index = 0
      /** @type {Record<string, unknown>} */
      const props = { ...element.props }
      if (element.children.length === 1) props.children = element.children[0]
      else if (element.children.length > 1) props.children = element.children
      let output
      try {
        output = element.type(props)
      } finally {
        current = outer
      }
      return renderNode(output)
    }

    const rendered = {
      type: element.type,
      props: element.props,
      children: element.children.map(renderNode),
    }
    const ref = element.props.ref
    if (ref !== null && typeof ref === 'object' && 'current' in ref) {
      const target = /** @type {{ current: unknown }} */ (ref)
      target.current = rendered
    }
    return rendered
  }

  function runEffects() {
    for (const { hook, callback } of queued.splice(0)) {
      if (typeof hook.cleanup === 'function') hook.cleanup()
      hook.cleanup = callback()
    }
  }

  function schedule() {
    if (scheduled) return
    scheduled = true
    queueMicrotask(() => {
      scheduled = false
      if (roots.length === 0) return
      for (const entry of roots) {
        entry.tree = renderNode(react.createElement(entry.Component, entry.props))
      }
      runEffects()
    })
  }

  return {
    react,
    /**
     * @param {Function} Component
     * @param {Record<string, unknown>} [props]
     */
    mount(Component, props = {}) {
      const entry = { Component, props, tree: null }
      roots.push(entry)
      entry.tree = renderNode(react.createElement(Component, props))
      runEffects()
      return entry.tree
    },
    /** @returns {unknown} */
    get tree() {
      return roots[0]?.tree ?? null
    },
    /** @returns {unknown[]} */
    get trees() {
      return roots.map((entry) => entry.tree)
    },
    /**
     * Mount entries keep their own hooks, so one consumer can leave while the
     * other stays mounted and polling.
     *
     * @param {Function} Component
     * @returns {boolean}
     */
    unmountComponent(Component) {
      const index = roots.findIndex((entry) => entry.Component === Component)
      if (index === -1) return false
      roots.splice(index, 1)
      const instance = instances.get(Component)
      if (instance !== undefined) {
        instance.unmounted = true
        for (const hook of instance.hooks) {
          if (hook !== null && typeof hook === 'object' && typeof hook.cleanup === 'function') {
            hook.cleanup()
          }
        }
        instances.delete(Component)
      }
      return true
    },
    unmount() {
      for (const instance of instances.values()) {
        instance.unmounted = true
        for (const hook of instance.hooks) {
          if (hook !== null && typeof hook === 'object' && typeof hook.cleanup === 'function') {
            hook.cleanup()
          }
        }
      }
      instances.clear()
      queued.length = 0
      roots.length = 0
    },
  }
}

/**
 * Let every queued microtask and async continuation settle.
 *
 * @param {number} [rounds]
 */
async function flush(rounds = 6) {
  for (let round = 0; round < rounds; round += 1) {
    await new Promise((resolve) => setImmediate(resolve))
  }
}

/**
 * Replace the timer functions with captured handles so polling and the read
 * timeout never keep the test process alive or depend on wall-clock time.
 */
function createTimerHarness() {
  const original = {
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
  }
  /** @type {any[]} */
  const timeouts = []
  /** @type {any[]} */
  const intervals = []

  globalThis.setTimeout = /** @type {any} */ (
    (callback, delay, ...args) => {
      const handle = { callback: () => callback(...args), delay, cleared: false }
      timeouts.push(handle)
      return handle
    }
  )
  globalThis.clearTimeout = /** @type {any} */ (
    (handle) => {
      if (handle !== null && typeof handle === 'object') handle.cleared = true
    }
  )
  globalThis.setInterval = /** @type {any} */ (
    (callback, delay) => {
      const handle = { callback, delay, cleared: false }
      intervals.push(handle)
      return handle
    }
  )
  globalThis.clearInterval = /** @type {any} */ (
    (handle) => {
      if (handle !== null && typeof handle === 'object') handle.cleared = true
    }
  )

  return {
    timeouts,
    intervals,
    restore() {
      globalThis.setTimeout = original.setTimeout
      globalThis.clearTimeout = original.clearTimeout
      globalThis.setInterval = original.setInterval
      globalThis.clearInterval = original.clearInterval
    },
  }
}

/**
 * @param {unknown} handler
 * @returns {() => void}
 */
function installFetch(handler) {
  const original = globalThis.fetch
  globalThis.fetch = /** @type {any} */ (handler)
  return () => {
    if (original === undefined) {
      delete globalThis.fetch
    } else {
      globalThis.fetch = original
    }
  }
}

/** @param {unknown} payload */
function jsonResponse(payload) {
  return { status: 200, ok: true, json: async () => payload }
}

function notFoundResponse() {
  return { status: 404, ok: false, json: async () => ({}) }
}

/**
 * @param {{ missingSlots?: string[] }} [options]
 */
function createFakeContext(options = {}) {
  const missingSlots = options.missingSlots ?? []
  /** @type {{ name: string | undefined, dispose: () => void }[]} */
  const effects = []
  /** @type {{ ns: string, dict: Record<string, Record<string, string>> }[]} */
  const dictionaries = []
  /** @type {string[]} */
  const bound = []
  /** @type {string[]} */
  const injections = []
  /** @type {{ options: Record<string, unknown>, component: unknown, disposed: boolean }[]} */
  const registrations = []
  /** @type {(() => void)[]} */
  const slotDisposers = []
  let localeDisposed = false

  const ctx = {
    /**
     * @param {() => () => void} callback
     * @param {string} [name]
     */
    effect(callback, name) {
      const dispose = callback()
      effects.push({ name, dispose })
      return dispose
    },
    locale: {
      /** @param {string} ns */
      bind(ns) {
        bound.push(ns)
        return (key) => `${ns}:${key}`
      },
      /**
       * @param {string} ns
       * @param {Record<string, Record<string, string>>} dict
       */
      register(ns, dict) {
        dictionaries.push({ ns, dict })
        return () => {
          localeDisposed = true
        }
      },
    },
    slots: {
      /**
       * @param {string} key
       * @param {() => () => void} callback
       */
      inject(key, callback) {
        injections.push(key)
        if (missingSlots.includes(key)) return () => {}
        const dispose = callback()
        slotDisposers.push(dispose)
        return dispose
      },
      /**
       * @param {Record<string, unknown>} options
       * @param {unknown} component
       */
      register(options, component) {
        const registration = { options, component, disposed: false }
        registrations.push(registration)
        return () => {
          registration.disposed = true
        }
      },
    },
  }

  return {
    ctx,
    effects,
    dictionaries,
    bound,
    injections,
    registrations,
    slotDisposers,
    isLocaleDisposed: () => localeDisposed,
  }
}

/**
 * Apply the client plugin with a fresh fake context, timer harness and fetch,
 * without mounting either consumer yet.
 *
 * @param {{ t?: unknown, fetch?: (url: unknown, init: any) => Promise<unknown>, missingSlots?: string[] }} [options]
 */
async function createMountedPlugin(options = {}) {
  const definitions = await loadClient()
  const timers = createTimerHarness()
  const calls = []
  const handler = options.fetch ?? (async () => jsonResponse({ listeners: [] }))
  const restoreFetch = installFetch((url, init) => {
    calls.push({ url, init })
    return handler(url, init)
  })

  const renderer = createRenderer()
  /** @type {any} */
  let plugin
  /** @type {ReturnType<typeof createFakeContext>} */
  let fake
  try {
    plugin = definitions[0].factory(() => renderer.react)
    fake = createFakeContext({ missingSlots: options.missingSlots })
    plugin.apply(fake.ctx)
  } catch (error) {
    renderer.unmount()
    restoreFetch()
    timers.restore()
    throw error
  }

  const section = fake.registrations.find((entry) => entry.options.name === 'settings.section')
  const indicator = fake.registrations.find(
    (entry) => entry.options.name === 'conversation.composer.dock',
  )

  return {
    renderer,
    timers,
    calls,
    fake,
    plugin,
    section,
    indicator,
    restore() {
      renderer.unmount()
      restoreFetch()
      timers.restore()
    },
  }
}

/**
 * Build the registered panel component and mount it with the fake runtime.
 *
 * @param {{ t?: unknown, fetch?: (url: unknown, init: any) => Promise<unknown> }} [options]
 */
async function mountPanel(options = {}) {
  const harness = await createMountedPlugin(options)
  try {
    const component = /** @type {Function} */ (harness.section.component)
    const props = options.t === undefined ? {} : { t: options.t }
    harness.renderer.mount(component, props)
  } catch (error) {
    harness.restore()
    throw error
  }
  return harness
}

/**
 * Build the registered indicator component and mount it with the fake runtime.
 *
 * @param {{ t?: unknown, fetch?: (url: unknown, init: any) => Promise<unknown> }} [options]
 */
async function mountIndicator(options = {}) {
  const harness = await createMountedPlugin(options)
  try {
    const component = /** @type {Function} */ (harness.indicator.component)
    const props = options.t === undefined ? {} : { t: options.t }
    harness.renderer.mount(component, props)
  } catch (error) {
    harness.restore()
    throw error
  }
  return harness
}

/**
 * @param {unknown} node
 * @param {(element: any) => boolean} predicate
 * @param {any[]} [matches]
 * @returns {any[]}
 */
function findAll(node, predicate, matches = []) {
  if (node === null || node === undefined || typeof node === 'string') return matches
  if (Array.isArray(node)) {
    for (const child of node) findAll(child, predicate, matches)
    return matches
  }
  if (typeof node !== 'object') return matches
  const element = /** @type {any} */ (node)
  if (element.type !== undefined && predicate(element)) matches.push(element)
  if (Array.isArray(element.children)) {
    for (const child of element.children) findAll(child, predicate, matches)
  }
  return matches
}

/**
 * @param {unknown} node
 * @param {(element: any) => boolean} predicate
 * @returns {any}
 */
function find(node, predicate) {
  return findAll(node, predicate)[0] ?? null
}

/** @param {unknown} node @returns {string} */
function textOf(node) {
  if (node === null || node === undefined) return ''
  if (typeof node === 'string') return node
  if (typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  return textOf(/** @type {any} */ (node).children)
}

/**
 * A fixed clock for the tests that assert the rendered time. The expected
 * string is computed with the same call the panel makes, so the assertions
 * hold for any locale or time zone.
 */
const FIXED_NOW = Date.UTC(2026, 0, 2, 14, 4, 5)

/**
 * Run a callback with a frozen clock. The panel reads `Date.now()`, so the
 * global `Date` is swapped for a subclass whose static `now()` returns `ms`.
 * Constructing a date with an argument still behaves exactly like the real
 * constructor, because the subclass adds no constructor of its own. The
 * original `Date` is restored even when the callback throws.
 *
 * @template T
 * @param {number} ms
 * @param {() => T | Promise<T>} callback
 * @returns {Promise<T>}
 */
async function withFixedNow(ms, callback) {
  const RealDate = globalThis.Date
  class FixedDate extends RealDate {
    /** @returns {number} */
    static now() {
      return ms
    }
  }
  globalThis.Date = /** @type {any} */ (FixedDate)
  try {
    return await callback()
  } finally {
    globalThis.Date = RealDate
  }
}

/**
 * Format a timestamp with the same `Intl` call the panel makes, so the
 * expected line carries the locale's separators, digit set and day-period
 * suffix instead of assuming a colon-separated Latin `HH:MM`.
 *
 * @param {number} ms
 * @returns {string}
 */
function expectedTime(ms) {
  return new Date(ms).toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
}

/** @param {number} ms @returns {string} */
function expectedUpdatedLine(ms) {
  return `Updated ${expectedTime(ms)}`
}

/** @param {number} ms @returns {string} */
function expectedStaleLine(ms) {
  return `Status could not be refreshed. Showing the last good reading from ${expectedTime(ms)}.`
}

/**
 * @param {string} className
 * @returns {(element: any) => boolean}
 */
function hasClass(className) {
  return (element) => {
    const value = element.props.className
    return typeof value === 'string' && value.split(' ').includes(className)
  }
}

/** @param {unknown} tree */
function clickRefresh(tree) {
  const button = find(tree, (element) => element.type === 'button')
  assert.ok(button, 'the panel should render a Refresh button')
  button.props.onClick()
}

/**
 * Check the indicator's derived state, label, detail, accessible label and
 * colour tone.
 *
 * @param {unknown} tree
 * @param {{ state: string, tone: string, label: string, detail: string }} expected
 */
function assertIndicator(tree, expected) {
  const root = find(tree, hasClass('dsh-portal-indicator'))
  assert.ok(root, 'the indicator should render')
  assert.equal(root.props.role, 'status')
  assert.equal(root.props['data-state'], expected.state)
  assert.equal(root.props['aria-label'], `${expected.label}. ${expected.detail}`)
  assert.equal(root.props.title, `${expected.label}. ${expected.detail}`)
  assert.equal(textOf(find(tree, hasClass('dsh-portal-indicator-label'))), expected.label)
  assert.equal(textOf(find(tree, hasClass('dsh-portal-indicator-detail'))), expected.detail)
  const dot = find(tree, hasClass('dsh-portal-indicator-dot'))
  assert.ok(dot, 'the indicator should render a dot')
  assert.equal(dot.props['data-state'], expected.state)
  assert.equal(dot.props['data-tone'], expected.tone)
}

test('registers the @lucasholik/dsh-portal module and its section and locale, and disposes them cleanly', async () => {
  const definitions = await loadClient()
  assert.equal(definitions.length, 1, 'the script should register exactly one module')

  const definition = definitions[0]
  assert.equal(definition.id, '@lucasholik/dsh-portal', 'the module id must equal the package name')

  /** @type {string[]} */
  const requested = []
  const plugin = /** @type {{ inject: string[], apply: (ctx: object) => void }} */ (
    definition.factory((specifier) => {
      requested.push(specifier)
      assert.equal(specifier, 'react')
      return { createElement }
    })
  )

  assert.deepEqual(requested, ['react'])
  assert.deepEqual(plugin.inject, ['slots', 'locale'])
  assert.equal(typeof plugin.apply, 'function')

  const fake = createFakeContext()
  plugin.apply(fake.ctx)

  assert.deepEqual(fake.bound, ['dsh-portal'])
  assert.equal(fake.dictionaries.length, 1)
  assert.equal(fake.dictionaries[0].ns, 'dsh-portal')
  assert.deepEqual(Object.keys(fake.dictionaries[0].dict), ['en'])

  const copy = fake.dictionaries[0].dict.en
  for (const key of [
    'tab',
    'title',
    'intro',
    'refresh',
    'refreshing',
    'loading',
    'unavailable',
    'error',
    'stale',
    'lastGood',
    'updated',
    'empty',
    'footer',
    'lastErrorLabel',
    'lastErrorHint',
    'recoveredLabel',
    'recoveredHint',
    'noError',
    'allowedLabel',
    'allAddresses',
    'stateStarting',
    'stateListening',
    'stateRetrying',
    'stateFailed',
    'stateClosed',
    'stateUnknown',
    'indicatorLoading',
    'indicatorLoadingDetail',
    'indicatorActive',
    'indicatorPartlyActive',
    'indicatorUnavailable',
    'indicatorNotConfigured',
    'indicatorStatusUnavailable',
    'indicatorRestarting',
    'indicatorRestartingDetail',
    'indicatorNotConfiguredDetail',
    'indicatorRouteAbsentDetail',
    'indicatorReadFailedDetail',
    'indicatorSettingsPointer',
    'indicatorCountListening',
    'indicatorCountStarting',
    'indicatorCountRetrying',
    'indicatorCountFailed',
    'indicatorCountClosed',
    'indicatorCountUnknown',
  ]) {
    assert.equal(typeof copy[key], 'string', `the en dictionary is missing "${key}"`)
    assert.ok(copy[key].length > 0, `the en dictionary entry "${key}" is empty`)
    assert.ok(!copy[key].includes('\u2014'), `the en dictionary entry "${key}" has an em dash`)
  }

  assert.equal(copy.tab, 'Portal listeners')
  assert.equal(copy.intro, "Read-only view of this plugin's listeners and who may reach them.")
  assert.equal(
    copy.footer,
    "Listeners are edited in the profile's cordis.patch.yml, then the Host is reloaded.",
  )

  assert.equal(fake.effects.length, 1)
  assert.equal(fake.effects[0].name, 'dsh-portal: locale')
  assert.deepEqual(fake.injections, ['settings.section', 'conversation.composer.dock'])

  assert.equal(fake.registrations.length, 2)
  const section = fake.registrations.find((entry) => entry.options.name === 'settings.section')
  assert.ok(section, 'the settings section should be registered')
  const { options, component } = section
  assert.equal(options.name, 'settings.section')
  assert.equal(options.id, 'portal')
  assert.equal(options.order, 30)
  assert.equal(
    'locale' in options,
    false,
    'the section registration must not carry a locale option',
  )
  assert.equal(typeof options.label, 'function')
  assert.equal(options.label(), 'dsh-portal:tab')
  assert.equal(typeof component, 'function')

  // The locale disposer returned by ctx.effect runs when the plugin unloads.
  for (const effect of fake.effects.splice(0).reverse()) effect.dispose()
  assert.equal(fake.isLocaleDisposed(), true)
})

test('registers and disposes the settings.section page and renders it with no props', async () => {
  const definitions = await loadClient()
  const timers = createTimerHarness()
  const calls = []
  const restoreFetch = installFetch(async (url, init) => {
    calls.push({ url, init })
    return jsonResponse({ listeners: [] })
  })
  const renderer = createRenderer()

  try {
    const plugin = /** @type {{ apply: (ctx: object) => void }} */ (
      definitions[0].factory(() => renderer.react)
    )
    const fake = createFakeContext()
    plugin.apply(fake.ctx)

    assert.deepEqual(fake.injections, ['settings.section', 'conversation.composer.dock'])
    assert.equal(fake.registrations.length, 2)
    const registration = fake.registrations.find(
      (entry) => entry.options.name === 'settings.section',
    )
    assert.ok(registration, 'the settings section should be registered')
    assert.equal(registration.options.name, 'settings.section')
    assert.equal(registration.options.order, 30)

    // The section owner's close affordance and standard props are not needed:
    // the component renders with no props at all.
    renderer.mount(registration.component)
    await flush()
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, '/api/dsh-portal/status')
    assert.equal(
      textOf(find(renderer.tree, (element) => element.type === 'h2')),
      'Portal listeners',
    )
    assert.equal(
      textOf(find(renderer.tree, hasClass('dsh-portal-intro'))),
      "Read-only view of this plugin's listeners and who may reach them.",
    )
    assert.equal(renderer.tree.props.className, 'dsh-portal-panel')
    assert.equal(renderer.tree.props.close, undefined)

    for (const dispose of fake.slotDisposers.splice(0).reverse()) dispose()
    assert.equal(registration.disposed, true, 'disposing the slot entry should unregister the page')
  } finally {
    renderer.unmount()
    restoreFetch()
    timers.restore()
  }
})

test('stays a classic script with no primitives, iframe or document-body writes', () => {
  assert.doesNotMatch(source, /@deepseek-ai\/dsh-client-ui-primitives/)
  assert.doesNotMatch(source, /<iframe/i)
  assert.doesNotMatch(source, /document\.body/)
  assert.doesNotMatch(source, /^\s*(?:import|export)\s/m, 'the client must remain a classic script')
})

test('uses the secondary label colour for the 12 px labels and the error hint', () => {
  assert.match(source, /\.dsh-portal-label\s*\{[^}]*--dsw-alias-label-secondary/)
  assert.match(source, /\.dsh-portal-hint\s*\{[^}]*--dsw-alias-label-secondary/)
})

test('falls back to the inline English dictionary when the slot injects no t', async () => {
  const panel = await mountPanel()
  try {
    await flush()
    const tree = panel.renderer.tree
    assert.equal(textOf(find(tree, (element) => element.type === 'h2')), 'Portal listeners')
    assert.equal(
      textOf(find(tree, hasClass('dsh-portal-intro'))),
      "Read-only view of this plugin's listeners and who may reach them.",
    )
    assert.equal(
      textOf(find(tree, hasClass('dsh-portal-footer'))),
      "Listeners are edited in the profile's cordis.patch.yml, then the Host is reloaded.",
    )
    assert.equal(textOf(find(tree, (element) => element.type === 'button')), 'Refresh')
  } finally {
    panel.restore()
  }
})

test('shows a recovered listener with a neutral treatment and errors red only while failing', async () => {
  const listeners = [
    {
      address: '127.0.0.1',
      port: 7443,
      state: 'listening',
      lastError: { code: 'EADDRINUSE', message: 'address already in use' },
      allow: ['100.64.0.0/10'],
    },
    {
      address: '127.0.0.1',
      port: 7444,
      state: 'retrying',
      lastError: { code: 'EADDRINUSE', message: 'address already in use' },
    },
    {
      address: '127.0.0.1',
      port: 7445,
      state: 'failed',
      lastError: { code: 'EACCES', message: 'permission denied' },
    },
    { address: '127.0.0.1', port: 7446, state: 'listening', lastError: null },
  ]
  const panel = await mountPanel({ fetch: async () => jsonResponse({ listeners }) })
  try {
    await flush()
    const tree = panel.renderer.tree

    const labels = findAll(tree, hasClass('dsh-portal-label')).map(textOf)
    assert.deepEqual(labels, [
      'Recovered',
      'Allowed clients',
      'Last error',
      'Allowed clients',
      'Last error',
      'Allowed clients',
      'Last error',
      'Allowed clients',
    ])

    const hints = findAll(tree, hasClass('dsh-portal-hint')).map(textOf)
    assert.deepEqual(hints, [
      'An earlier attempt failed; the listener is up now.',
      'From the most recent failed attempt.',
      'From the most recent failed attempt.',
    ])

    const tones = findAll(tree, hasClass('dsh-portal-error-code')).map(
      (element) => element.props['data-tone'],
    )
    assert.deepEqual(tones, ['recovered', 'error', 'error'])
    assert.equal(textOf(find(tree, hasClass('dsh-portal-no-error'))), 'No errors recorded.')
    assert.equal(textOf(find(tree, hasClass('dsh-portal-all-addresses'))), 'All addresses')
  } finally {
    panel.restore()
  }
})

test('keeps the last good snapshot and marks it stale after a failed refresh', async () => {
  let mode = 'ok'
  const listener = {
    address: '10.0.0.5',
    port: 8443,
    state: 'listening',
    lastError: null,
    allow: ['100.64.0.0/10'],
  }
  await withFixedNow(FIXED_NOW, async () => {
    const panel = await mountPanel({
      fetch: async () => {
        if (mode === 'ok') return jsonResponse({ listeners: [listener] })
        if (mode === 'missing') return notFoundResponse()
        throw new TypeError('network is down')
      },
    })
    try {
      await flush()
      assert.equal(
        textOf(find(panel.renderer.tree, hasClass('dsh-portal-target'))),
        '10.0.0.5:8443',
      )

      mode = 'network'
      clickRefresh(panel.renderer.tree)
      await flush()

      assert.ok(find(panel.renderer.tree, hasClass('dsh-portal-list')), 'the list should survive')
      assert.equal(
        textOf(find(panel.renderer.tree, hasClass('dsh-portal-target'))),
        '10.0.0.5:8443',
      )
      const updated = find(panel.renderer.tree, hasClass('dsh-portal-updated'))
      assert.ok(updated, 'the last good reading should keep its updated line')
      assert.equal(
        textOf(updated),
        expectedUpdatedLine(FIXED_NOW),
        'the updated line should render the frozen time exactly',
      )
      const stale = find(panel.renderer.tree, hasClass('dsh-portal-stale'))
      assert.ok(stale, 'a stale note should be shown')
      assert.equal(
        textOf(stale),
        expectedStaleLine(FIXED_NOW),
        'the stale note should render the frozen time exactly',
      )
      assert.equal(stale.props.role, undefined, 'the stale note must not be a live region')

      const live = findAll(panel.renderer.tree, (element) => element.props.role === 'status')
      assert.equal(live.length, 1, 'there should be exactly one persistent live region')
      assert.equal(textOf(live[0]), '', 'polling failures should not be announced')

      // A 404 after a good reading is a refresh failure, not a verdict about
      // the portal, so the snapshot still survives.
      mode = 'missing'
      clickRefresh(panel.renderer.tree)
      await flush()
      assert.ok(find(panel.renderer.tree, hasClass('dsh-portal-list')), 'the list should survive')
      assert.ok(find(panel.renderer.tree, hasClass('dsh-portal-stale')))
    } finally {
      panel.restore()
    }
  })
})

test('shows the no-listener and error copy only when there has never been a snapshot', async () => {
  const missing = await mountPanel({ fetch: async () => notFoundResponse() })
  try {
    await flush()
    const message = find(missing.renderer.tree, hasClass('dsh-portal-message'))
    assert.ok(message, 'the missing route should show a message')
    const copy = textOf(message)
    assert.match(copy, /not active/)
    assert.match(copy, /cordis\.patch\.yml/)
    assert.match(copy, /Host log/)
    assert.equal(message.props.role, undefined)
    assert.equal(
      textOf(find(missing.renderer.tree, (element) => element.props.role === 'status')),
      copy,
    )
  } finally {
    missing.restore()
  }

  const failed = await mountPanel({
    fetch: async () => {
      throw new TypeError('network is down')
    },
  })
  try {
    await flush()
    const message = find(failed.renderer.tree, hasClass('dsh-portal-message'))
    assert.ok(message, 'a failed read should show a message')
    const copy = textOf(message)
    assert.match(copy, /could not be loaded/)
    assert.doesNotMatch(copy, /not active/)
    assert.equal(message.props.role, undefined)
  } finally {
    failed.restore()
  }
})

test('marks the panel and button busy while reading, then shows the updated time', async () => {
  const gate = createGate()

  await withFixedNow(FIXED_NOW, async () => {
    const panel = await mountPanel({ fetch: () => gate.promise })
    try {
      await flush()

      let section = find(panel.renderer.tree, (element) => element.type === 'section')
      let button = find(panel.renderer.tree, (element) => element.type === 'button')
      assert.equal(section.props['aria-busy'], 'true')
      assert.equal(button.props.disabled, true)
      assert.equal(textOf(button), 'Refreshing')

      const live = findAll(panel.renderer.tree, (element) => element.props.role === 'status')
      assert.equal(live.length, 1)
      assert.equal(textOf(live[0]), 'Loading listener status...')
      const loading = find(panel.renderer.tree, hasClass('dsh-portal-message'))
      assert.equal(loading.props.role, undefined, 'the visible message is not the live region')

      gate.resolve(jsonResponse({ listeners: [] }))
      await flush()

      section = find(panel.renderer.tree, (element) => element.type === 'section')
      button = find(panel.renderer.tree, (element) => element.type === 'button')
      assert.equal(section.props['aria-busy'], 'false')
      assert.equal(button.props.disabled, false)
      assert.equal(textOf(button), 'Refresh')

      const updated = find(panel.renderer.tree, hasClass('dsh-portal-updated'))
      assert.ok(updated, 'a successful read should show the updated time')
      assert.equal(
        textOf(updated),
        expectedUpdatedLine(FIXED_NOW),
        'the updated line should render the frozen time exactly',
      )
      assert.equal(updated.props.role, undefined, 'the updated line must not be a live region')
      assert.equal(
        textOf(find(panel.renderer.tree, (element) => element.props.role === 'status')),
        '',
      )
    } finally {
      panel.restore()
    }
  })
})

test('pauses polling while hidden, never overlaps reads, and aborts a hung read', async () => {
  const originalDocument = globalThis.document
  globalThis.document = /** @type {any} */ ({ visibilityState: 'hidden' })

  let mode = 'pending'
  /** @type {AbortSignal[]} */
  const signals = []
  /** @type {{ promise: Promise<unknown>, resolve: (value: unknown) => void, reject: (reason?: unknown) => void }[]} */
  const gates = []

  const panel = await mountPanel({
    fetch: (_url, init) => {
      signals.push(init.signal)
      if (mode === 'success') return Promise.resolve(jsonResponse({ listeners: [] }))
      const gate = createGate()
      gates.push(gate)
      init.signal.addEventListener('abort', () => gate.reject(new Error('aborted')), { once: true })
      return gate.promise
    },
  })

  try {
    await flush()
    assert.equal(panel.calls.length, 1)
    assert.equal(panel.timers.intervals.length, 1)
    assert.equal(panel.timers.intervals[0].delay, 5_000)
    assert.equal(panel.timers.timeouts[0].delay, 10_000)

    // A hidden page skips the tick.
    panel.timers.intervals[0].callback()
    await flush()
    assert.equal(panel.calls.length, 1)

    // A visible tick cannot overlap the read that is still in flight, and
    // neither can a manual refresh.
    const page = /** @type {any} */ (globalThis.document)
    page.visibilityState = 'visible'
    panel.timers.intervals[0].callback()
    clickRefresh(panel.renderer.tree)
    await flush()
    assert.equal(panel.calls.length, 1)

    // The per-read timeout aborts the hung request and releases the guard.
    panel.timers.timeouts[0].callback()
    await flush()
    assert.equal(signals[0].aborted, true)
    assert.equal(panel.calls.length, 1)
    const button = find(panel.renderer.tree, (element) => element.type === 'button')
    assert.equal(button.props.disabled, false)

    // A later refresh works, so the hung read did not block the panel for ever.
    mode = 'success'
    clickRefresh(panel.renderer.tree)
    await flush()
    assert.equal(panel.calls.length, 2)
    assert.ok(find(panel.renderer.tree, hasClass('dsh-portal-updated')))

    // A read still in flight is aborted when the panel unmounts.
    mode = 'pending'
    clickRefresh(panel.renderer.tree)
    await flush()
    assert.equal(panel.calls.length, 3)
    assert.equal(signals[2].aborted, false)
    panel.renderer.unmount()
    assert.equal(signals[2].aborted, true)
    assert.equal(panel.timers.intervals[0].cleared, true)
    await flush()
  } finally {
    panel.restore()
    if (globalThis.document !== originalDocument) {
      if (originalDocument === undefined) {
        delete globalThis.document
      } else {
        globalThis.document = originalDocument
      }
    }
  }
})

/**
 * The Settings section keeps a visited tab mounted while another tab is shown.
 * The page stays visible but the panel root is `display: none`, so a tick must
 * be skipped while the root has no client rects and resume once it has one.
 */
test('skips a tick while the panel root is not rendered, and resumes when it is', async () => {
  const panel = await mountPanel()
  try {
    await flush()
    assert.equal(panel.calls.length, 1)

    const section = find(panel.renderer.tree, (element) => element.type === 'section')
    assert.ok(section, 'the panel should render a root section')
    const root = /** @type {{ current: any }} */ (section.props.ref)
    assert.ok(root !== null && typeof root === 'object' && 'current' in root)

    // A ref not yet attached, or a runtime without getClientRects, counts as
    // visible, so an ordinary tick still reads.
    panel.timers.intervals[0].callback()
    await flush()
    assert.equal(panel.calls.length, 2)

    root.current.getClientRects = () => []
    panel.timers.intervals[0].callback()
    await flush()
    assert.equal(panel.calls.length, 2, 'a hidden panel should skip the tick')

    // The same interval keeps running, so a visible panel reads again with the
    // five-second cadence unchanged.
    root.current.getClientRects = () => [{}]
    panel.timers.intervals[0].callback()
    await flush()
    assert.equal(panel.calls.length, 3)
    assert.equal(panel.timers.intervals[0].delay, 5_000)
  } finally {
    panel.restore()
  }
})

test('registers the indicator in the composer dock with no props and disposes it with its slot', async () => {
  const harness = await createMountedPlugin()
  try {
    assert.deepEqual(harness.fake.injections, ['settings.section', 'conversation.composer.dock'])
    assert.equal(harness.fake.registrations.length, 2)

    const registration = harness.indicator
    assert.ok(registration, 'the composer dock registration should exist')
    assert.equal(registration.options.name, 'conversation.composer.dock')
    assert.equal(registration.options.id, 'portal')
    assert.equal(registration.options.order, 2)
    assert.equal('label' in registration.options, false)
    assert.equal(typeof registration.component, 'function')

    harness.renderer.mount(registration.component)
    await flush()
    assertIndicator(harness.renderer.tree, {
      state: 'not-configured',
      tone: 'neutral',
      label: 'Portal not configured',
      detail: 'No listeners configured. See Settings, Portal listeners.',
    })

    harness.fake.slotDisposers[1]()
    assert.equal(
      registration.disposed,
      true,
      'disposing the dock slot should unregister the indicator',
    )
    assert.equal(harness.section.disposed, false, 'the settings slot should stay registered')
  } finally {
    harness.restore()
  }
})

test('leaves the indicator absent when the composer dock slot never fires', async () => {
  const harness = await createMountedPlugin({ missingSlots: ['conversation.composer.dock'] })
  try {
    assert.deepEqual(harness.fake.injections, ['settings.section', 'conversation.composer.dock'])
    assert.equal(harness.fake.registrations.length, 1)
    assert.equal(harness.fake.registrations[0].options.name, 'settings.section')
    assert.equal(harness.indicator, undefined)
    assert.equal(harness.fake.slotDisposers.length, 1)
  } finally {
    harness.restore()
  }
})

test('shares one interval and one in-flight read between the settings page and the indicator', async () => {
  const listener = { address: '127.0.0.1', port: 3088, state: 'listening', lastError: null }
  let mode = 'pending'
  /** @type {AbortSignal[]} */
  const signals = []
  /** @type {ReturnType<typeof createGate>[]} */
  const gates = []
  const harness = await createMountedPlugin({
    fetch: (_url, init) => {
      signals.push(init.signal)
      if (mode === 'success') return Promise.resolve(jsonResponse({ listeners: [listener] }))
      const gate = createGate()
      gates.push(gate)
      init.signal.addEventListener('abort', () => gate.reject(new Error('aborted')), { once: true })
      return gate.promise
    },
  })

  try {
    harness.renderer.mount(harness.section.component)
    await flush()
    assert.equal(harness.calls.length, 1)
    assert.equal(harness.timers.intervals.length, 1)
    assert.equal(harness.timers.intervals[0].delay, 5_000)
    assert.equal(harness.timers.timeouts.length, 1)

    harness.renderer.mount(harness.indicator.component)
    await flush()
    assert.equal(harness.calls.length, 1, 'the second consumer must not start another read')
    assert.equal(harness.timers.intervals.length, 1, 'the second consumer must share the interval')
    assert.equal(
      harness.timers.timeouts.length,
      1,
      'the second consumer must share the read timeout',
    )
    assert.equal(
      textOf(find(harness.renderer.trees[1], hasClass('dsh-portal-indicator-label'))),
      'Portal checking status',
    )

    gates[0].resolve(jsonResponse({ listeners: [listener] }))
    await flush()
    assert.equal(harness.calls.length, 1)
    assert.equal(
      textOf(find(harness.renderer.trees[0], hasClass('dsh-portal-target'))),
      '127.0.0.1:3088',
    )
    assertIndicator(harness.renderer.trees[1], {
      state: 'active',
      tone: 'success',
      label: 'Portal active',
      detail: '1 listening. See Settings, Portal listeners.',
    })

    assert.equal(harness.renderer.unmountComponent(harness.indicator.component), true)
    assert.equal(harness.timers.intervals[0].cleared, false)
    mode = 'success'
    harness.timers.intervals[0].callback()
    await flush()
    assert.equal(harness.calls.length, 2, 'the remaining consumer should keep polling')

    mode = 'pending'
    clickRefresh(harness.renderer.tree)
    await flush()
    assert.equal(harness.calls.length, 3)
    assert.equal(signals[2].aborted, false)
    assert.equal(harness.renderer.unmountComponent(harness.section.component), true)
    assert.equal(signals[2].aborted, true, 'the last unmount should abort the hung read')
    assert.equal(
      harness.timers.intervals[0].cleared,
      true,
      'the last unmount should clear the timer',
    )
    assert.equal(
      harness.timers.timeouts.at(-1).cleared,
      true,
      'the last unmount should clear the read timeout',
    )
    await flush()
  } finally {
    harness.restore()
  }
})

test('skips a tick only while every subscriber root is unrendered, and resumes when one is rendered', async () => {
  const harness = await createMountedPlugin()
  try {
    harness.renderer.mount(harness.section.component)
    harness.renderer.mount(harness.indicator.component)
    await flush()
    assert.equal(harness.calls.length, 1)

    const section = find(harness.renderer.trees[0], (element) => element.type === 'section')
    assert.ok(section, 'the panel should render a root section')
    const panelRoot = /** @type {{ current: any }} */ (section.props.ref)
    const indicatorElement = find(harness.renderer.trees[1], hasClass('dsh-portal-indicator'))
    assert.ok(indicatorElement, 'the indicator should render a root element')
    const indicatorRoot = /** @type {{ current: any }} */ (indicatorElement.props.ref)

    panelRoot.current.getClientRects = () => []
    indicatorRoot.current.getClientRects = () => []
    harness.timers.intervals[0].callback()
    await flush()
    assert.equal(harness.calls.length, 1, 'no rendered subscriber should skip the tick')

    indicatorRoot.current.getClientRects = () => [{}]
    harness.timers.intervals[0].callback()
    await flush()
    assert.equal(
      harness.calls.length,
      2,
      'one rendered subscriber should keep the shared poller reading',
    )
    assert.equal(harness.timers.intervals.length, 1)
  } finally {
    harness.restore()
  }
})

test('maps each shared status view to the indicator label, detail and colour tone', async () => {
  const listening = { address: '127.0.0.1', port: 3088, state: 'listening', lastError: null }
  const retrying = { address: '127.0.0.1', port: 3089, state: 'retrying' }
  const failed = { address: '127.0.0.1', port: 3090, state: 'failed' }

  /**
   * @param {{ fetch: (url: unknown, init: any) => Promise<unknown> }} options
   * @param {{ state: string, tone: string, label: string, detail: string }} expected
   */
  async function expectIndicatorState(options, expected) {
    const harness = await mountIndicator(options)
    try {
      await flush()
      assertIndicator(harness.renderer.tree, expected)
    } finally {
      harness.restore()
    }
  }

  const loadingGate = createGate()
  await expectIndicatorState(
    {
      fetch: (_url, init) => {
        init.signal.addEventListener('abort', () => loadingGate.reject(new Error('aborted')), {
          once: true,
        })
        return loadingGate.promise
      },
    },
    {
      state: 'loading',
      tone: 'neutral',
      label: 'Portal checking status',
      detail: 'Reading listener status. See Settings, Portal listeners.',
    },
  )

  await expectIndicatorState(
    { fetch: async () => jsonResponse({ listeners: [listening] }) },
    {
      state: 'active',
      tone: 'success',
      label: 'Portal active',
      detail: '1 listening. See Settings, Portal listeners.',
    },
  )

  await expectIndicatorState(
    { fetch: async () => jsonResponse({ listeners: [listening, retrying] }) },
    {
      state: 'partly-active',
      tone: 'warn',
      label: 'Portal partly active',
      detail: '1 listening, 1 retrying. See Settings, Portal listeners.',
    },
  )

  await expectIndicatorState(
    { fetch: async () => jsonResponse({ listeners: [retrying, failed] }) },
    {
      state: 'unavailable',
      tone: 'error',
      label: 'Portal unavailable',
      detail: '1 retrying, 1 failed. See Settings, Portal listeners.',
    },
  )

  await expectIndicatorState(
    { fetch: async () => jsonResponse({ listeners: [] }) },
    {
      state: 'not-configured',
      tone: 'neutral',
      label: 'Portal not configured',
      detail: 'No listeners configured. See Settings, Portal listeners.',
    },
  )

  await expectIndicatorState(
    { fetch: async () => notFoundResponse() },
    {
      state: 'status-unavailable',
      tone: 'error',
      label: 'Portal status unavailable',
      detail: 'The status route is absent. See Settings, Portal listeners.',
    },
  )

  await expectIndicatorState(
    {
      fetch: async () => {
        throw new TypeError('network is down')
      },
    },
    {
      state: 'status-unavailable',
      tone: 'error',
      label: 'Portal status unavailable',
      detail: 'The status route could not be read. See Settings, Portal listeners.',
    },
  )
})

test('shows the local save-triggered restarting state until the status route reports again', async () => {
  const listener = { address: '127.0.0.1', port: 3088, state: 'listening', lastError: null }
  let mode = 'ok'
  const harness = await mountIndicator({
    fetch: async () => {
      if (mode === 'ok') return jsonResponse({ listeners: [listener] })
      if (mode === 'missing') return notFoundResponse()
      throw new TypeError('network is down')
    },
  })
  try {
    await flush()
    assertIndicator(harness.renderer.tree, {
      state: 'active',
      tone: 'success',
      label: 'Portal active',
      detail: '1 listening. See Settings, Portal listeners.',
    })

    harness.plugin.statusStore.markRestarting()
    await flush()
    assertIndicator(harness.renderer.tree, {
      state: 'restarting',
      tone: 'warn',
      label: 'Portal restarting',
      detail: 'Waiting for the Portal to report again. See Settings, Portal listeners.',
    })

    mode = 'missing'
    harness.timers.intervals[0].callback()
    await flush()
    assertIndicator(harness.renderer.tree, {
      state: 'restarting',
      tone: 'warn',
      label: 'Portal restarting',
      detail: 'Waiting for the Portal to report again. See Settings, Portal listeners.',
    })

    mode = 'ok'
    harness.timers.intervals[0].callback()
    await flush()
    assertIndicator(harness.renderer.tree, {
      state: 'active',
      tone: 'success',
      label: 'Portal active',
      detail: '1 listening. See Settings, Portal listeners.',
    })
  } finally {
    harness.restore()
  }
})

test('keeps the restarting state when a read was already in flight', async () => {
  const listener = { address: '127.0.0.1', port: 3088, state: 'listening', lastError: null }
  const gate = createGate()
  let reads = 0
  const harness = await mountIndicator({
    fetch: () => {
      reads += 1
      if (reads === 1) return Promise.resolve(jsonResponse({ listeners: [listener] }))
      if (reads === 2) return gate.promise
      return Promise.resolve(jsonResponse({ listeners: [listener] }))
    },
  })
  try {
    await flush()
    assertIndicator(harness.renderer.tree, {
      state: 'active',
      tone: 'success',
      label: 'Portal active',
      detail: '1 listening. See Settings, Portal listeners.',
    })

    harness.timers.intervals[0].callback()
    await flush()
    assert.equal(harness.calls.length, 2)

    harness.plugin.statusStore.markRestarting()
    await flush()
    assertIndicator(harness.renderer.tree, {
      state: 'restarting',
      tone: 'warn',
      label: 'Portal restarting',
      detail: 'Waiting for the Portal to report again. See Settings, Portal listeners.',
    })

    gate.resolve(jsonResponse({ listeners: [listener] }))
    await flush()
    assertIndicator(harness.renderer.tree, {
      state: 'restarting',
      tone: 'warn',
      label: 'Portal restarting',
      detail: 'Waiting for the Portal to report again. See Settings, Portal listeners.',
    })

    harness.timers.intervals[0].callback()
    await flush()
    assertIndicator(harness.renderer.tree, {
      state: 'active',
      tone: 'success',
      label: 'Portal active',
      detail: '1 listening. See Settings, Portal listeners.',
    })
  } finally {
    harness.restore()
  }
})

test('renders the indicator through the injected translator', async () => {
  const t = (key) => `translated:${key}`
  const listener = { address: '127.0.0.1', port: 3088, state: 'listening', lastError: null }
  const harness = await mountIndicator({
    t,
    fetch: async () => jsonResponse({ listeners: [listener] }),
  })
  try {
    await flush()
    assertIndicator(harness.renderer.tree, {
      state: 'active',
      tone: 'success',
      label: 'translated:indicatorActive',
      detail: '1 translated:indicatorCountListening. translated:indicatorSettingsPointer',
    })
  } finally {
    harness.restore()
  }
})

test('renders the indicator as non-interactive status text without touching the Settings DOM', async () => {
  const harness = await mountIndicator()
  try {
    await flush()
    const tree = harness.renderer.tree
    const root = find(tree, hasClass('dsh-portal-indicator'))
    assert.ok(root)
    assert.equal(root.props.role, 'status')
    assert.equal(root.props.onClick, undefined)
    assert.equal(root.props.tabIndex, undefined)
    assert.equal(
      find(tree, (element) => element.type === 'button' || element.type === 'a'),
      null,
    )
    assert.equal(
      find(tree, (element) => typeof element.props.onClick === 'function'),
      null,
    )
  } finally {
    harness.restore()
  }

  assert.doesNotMatch(source, /document\.querySelector/)
  assert.doesNotMatch(source, /settings\.(?:launcher|notice|open)/)
  assert.doesNotMatch(source, /selectPanel/)
})

test('maps every indicator tone to a host theme token and hides detail on narrow screens', () => {
  const tones = {
    neutral: '--dsw-alias-label-tertiary',
    success: '--dsw-alias-state-success-primary',
    warn: '--dsw-alias-state-warn-primary',
    error: '--dsw-alias-state-error-primary',
  }
  for (const [tone, token] of Object.entries(tones)) {
    assert.match(
      source,
      new RegExp(`\\.dsh-portal-indicator-dot\\[data-tone='${tone}'\\][^}]*${token}`),
    )
  }
  assert.match(
    source,
    /@media \(max-width: 480px\) \{\s*\.dsh-portal-indicator-detail \{\s*display: none;/,
  )
})

/**
 * A promise whose settlement the test controls.
 */
function createGate() {
  /** @type {(value: unknown) => void} */
  let resolve = () => {}
  /** @type {(reason?: unknown) => void} */
  let reject = () => {}
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}
