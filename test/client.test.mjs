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
  /** @type {any[]} */
  const focused = []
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
      /** Record that this node received focus. */
      focus() {
        this.focused = true
        focused.push(this)
      },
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
    /** @returns {any[]} */
    get focused() {
      return focused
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
 * Find a button by its visible label.
 *
 * @param {unknown} tree
 * @param {string} label
 * @returns {any}
 */
function buttonByText(tree, label) {
  return find(tree, (element) => element.type === 'button' && textOf(element) === label)
}

/**
 * Click a button by its visible label.
 *
 * @param {unknown} tree
 * @param {string} label
 * @returns {any}
 */
function clickButton(tree, label) {
  const button = buttonByText(tree, label)
  assert.ok(button, `the panel should render a "${label}" button`)
  button.props.onClick()
  return button
}

/**
 * Find the input associated with a label inside a subtree.
 *
 * @param {unknown} node
 * @param {string} labelText
 * @returns {any}
 */
function inputByLabel(node, labelText) {
  const label = find(node, (element) => element.type === 'label' && textOf(element) === labelText)
  assert.ok(label, `the form should render the label "${labelText}"`)
  const input = find(
    node,
    (element) => element.type === 'input' && element.props.id === label.props.htmlFor,
  )
  assert.ok(input, `the label "${labelText}" should point at an input`)
  return input
}

/**
 * Find one listener fieldset by its legend text.
 *
 * @param {unknown} tree
 * @param {string} legendText
 * @returns {any}
 */
function fieldsetByLegend(tree, legendText) {
  return find(
    tree,
    (element) =>
      element.type === 'fieldset' &&
      textOf(find(element, (child) => child.type === 'legend')) === legendText,
  )
}

/**
 * Change a controlled text input.
 *
 * @param {any} input
 * @param {string} value
 */
function changeInput(input, value) {
  assert.ok(input, 'the input should exist')
  input.props.onChange({ target: { value } })
}

/**
 * Change a controlled checkbox.
 *
 * @param {any} input
 * @param {boolean} checked
 */
function changeCheckbox(input, checked) {
  assert.ok(input, 'the checkbox should exist')
  input.props.onChange({ target: { checked } })
}

/**
 * A JSON response with an explicit media type, unlike the minimal stand-in
 * used by the read-only tests.
 *
 * @param {unknown} payload
 * @param {number} [status]
 * @param {string} [contentType]
 */
function jsonHttpResponse(payload, status = 200, contentType = 'application/json') {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: {
      /** @param {string} name */
      get(name) {
        return name.toLowerCase() === 'content-type' ? contentType : null
      },
    },
    json: async () => payload,
  }
}

/**
 * A scripted router for the status and configuration routes. Tests mutate the
 * returned state to control the next response and inspect the calls made.
 *
 * @param {{
 *   config?: Record<string, unknown>,
 *   status?: Record<string, unknown>[],
 *   post?: (body: any) => Promise<unknown> | unknown,
 *   configError?: 'missing' | 'throw' | null,
 * }} [initial]
 */
function createScriptedFetch(initial = {}) {
  const state = {
    config: initial.config ?? { listeners: [], canEdit: true },
    status: initial.status ?? [],
    post: initial.post ?? null,
    configError: initial.configError ?? null,
  }
  const calls = {
    /** @type {{ url: unknown, init: any }[]} */
    configGets: [],
    /** @type {{ url: unknown, init: any, body: any }[]} */
    configPosts: [],
    /** @type {{ url: unknown, init: any }[]} */
    statusGets: [],
  }
  /** @param {unknown} url @param {any} init */
  async function handler(url, init = {}) {
    if (url === '/api/dsh-portal/status') {
      calls.statusGets.push({ url, init })
      return jsonResponse({ listeners: state.status })
    }
    if (url === '/api/dsh-portal/config') {
      if (init.method === 'POST') {
        const body = JSON.parse(init.body)
        calls.configPosts.push({ url, init, body })
        if (state.post === null) throw new Error('unexpected configuration POST')
        return state.post(body)
      }
      calls.configGets.push({ url, init })
      if (state.configError === 'missing') return notFoundResponse()
      if (state.configError === 'throw') throw new TypeError('network is down')
      return jsonHttpResponse(state.config)
    }
    throw new Error(`unexpected URL ${String(url)}`)
  }
  return { state, calls, handler }
}

/**
 * Check the indicator's state, label and colour tone, and that it is collapsed
 * or expanded as expected.
 *
 * @param {unknown} tree
 * @param {{ state: string, tone: string, label: string, expanded?: boolean, detailsLabel?: string }} expected
 */
function assertIndicator(tree, expected) {
  const root = find(tree, hasClass('dsh-portal-indicator'))
  assert.ok(root, 'the indicator should render')
  assert.equal(root.props.role, 'status')
  assert.equal(root.props['data-state'], expected.state)
  assert.equal(root.props['aria-label'], expected.label)
  assert.equal(root.props.title, undefined)
  assert.equal(textOf(find(tree, hasClass('dsh-portal-indicator-label'))), expected.label)
  assert.equal(find(tree, hasClass('dsh-portal-indicator-detail')), null)
  const toggle = find(tree, hasClass('dsh-portal-indicator-toggle'))
  assert.ok(toggle, 'the indicator should render a toggle control')
  assert.equal(toggle.type, 'button')
  assert.equal(toggle.props.type, 'button')
  assert.equal(toggle.props['aria-label'], expected.label)
  assert.equal(toggle.props['aria-expanded'], expected.expanded === true ? 'true' : 'false')
  assert.equal(typeof toggle.props['aria-controls'], 'string')
  assert.ok(toggle.props['aria-controls'].length > 0)
  assert.equal(typeof toggle.props.onClick, 'function')
  assert.equal(typeof toggle.props.onKeyDown, 'function')
  assert.equal(textOf(toggle), expected.label)
  const dot = find(tree, hasClass('dsh-portal-indicator-dot'))
  assert.ok(dot, 'the indicator should render a dot')
  assert.ok(find(toggle, hasClass('dsh-portal-indicator-dot')), 'the dot should be in the toggle')
  assert.equal(dot.props['data-state'], expected.state)
  assert.equal(dot.props['data-tone'], expected.tone)
  assert.equal(dot.props['aria-hidden'], true)
  const details = find(tree, hasClass('dsh-portal-indicator-details'))
  if (expected.expanded === true) {
    assert.ok(details, 'the expanded indicator should render its details region')
    assert.equal(details.type, 'div')
    assert.equal(details.props.id, toggle.props['aria-controls'])
    assert.equal(details.props.role, 'region')
    assert.equal(details.props['aria-label'], expected.detailsLabel ?? 'Listener details')
  } else {
    assert.equal(details, null, 'the collapsed indicator should not render its details region')
  }
}

/**
 * Find the indicator's toggle control in the current tree.
 *
 * @param {unknown} tree
 * @returns {any}
 */
function indicatorToggle(tree) {
  const toggle = find(tree, hasClass('dsh-portal-indicator-toggle'))
  assert.ok(toggle, 'the indicator should render a toggle control')
  return toggle
}

/**
 * Activate the indicator's toggle like a pointer click, then let React render.
 *
 * @param {{ renderer: { tree: unknown } }} harness
 */
async function clickIndicator(harness) {
  indicatorToggle(harness.renderer.tree).props.onClick()
  await flush()
}

/**
 * Activate the indicator's toggle with a key press, reporting whether the
 * default was suppressed. A native button activates on Enter and Space.
 *
 * @param {{ renderer: { tree: unknown } }} harness
 * @param {string} key
 * @returns {Promise<boolean>}
 */
async function pressIndicatorKey(harness, key) {
  let prevented = false
  indicatorToggle(harness.renderer.tree).props.onKeyDown({
    key,
    preventDefault() {
      prevented = true
    },
  })
  await flush()
  return prevented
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
    'helpTitle',
    'helpMachine',
    'helpAddress',
    'helpAccess',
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
    'indicatorActive',
    'indicatorPartlyActive',
    'indicatorUnavailable',
    'indicatorNotConfigured',
    'indicatorStatusUnavailable',
    'indicatorRestarting',
    'indicatorListenerSingular',
    'indicatorListenerPlural',
    'indicatorDetailsLabel',
    'indicatorDetailsUnavailable',
    'indicatorNotConfiguredDetail',
  ]) {
    assert.equal(typeof copy[key], 'string', `the en dictionary is missing "${key}"`)
    assert.ok(copy[key].length > 0, `the en dictionary entry "${key}" is empty`)
    assert.ok(!copy[key].includes('\u2014'), `the en dictionary entry "${key}" has an em dash`)
  }
  for (const key of [
    'indicatorLoadingDetail',
    'indicatorRestartingDetail',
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
    assert.equal(Object.hasOwn(copy, key), false, `the obsolete key "${key}" should be removed`)
  }
  assert.equal(copy.indicatorListenerSingular, 'listener')
  assert.equal(copy.indicatorListenerPlural, 'listeners')
  assert.equal(copy.indicatorDetailsLabel, 'Listener details')
  assert.equal(copy.indicatorDetailsUnavailable, 'Listener details are not available yet.')
  assert.equal(copy.indicatorNotConfiguredDetail, 'No listeners configured.')

  assert.equal(copy.tab, 'Portal listeners')
  assert.equal(
    copy.intro,
    "View this plugin's listeners and who may reach them, or edit the configuration.",
  )
  assert.equal(
    copy.footer,
    "Listener changes are saved to the profile's configuration and restart the Portal; without a configuration editor, edit cordis.patch.yml and reload the Host.",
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
      "View this plugin's listeners and who may reach them, or edit the configuration.",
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
      "View this plugin's listeners and who may reach them, or edit the configuration.",
    )
    assert.equal(
      textOf(find(tree, hasClass('dsh-portal-footer'))),
      "Listener changes are saved to the profile's configuration and restart the Portal; without a configuration editor, edit cordis.patch.yml and reload the Host.",
    )
    assert.equal(textOf(find(tree, (element) => element.type === 'button')), 'Refresh')
  } finally {
    panel.restore()
  }
})

test('shows the compact listener help on the page in read-only and edit mode', async () => {
  const router = createScriptedFetch({
    config: { listeners: [{ address: '127.0.0.1', port: 3088 }], canEdit: true },
    status: [{ address: '127.0.0.1', port: 3088, state: 'listening', lastError: null }],
  })
  const panel = await mountPanel({ fetch: router.handler })
  try {
    await flush()
    const expected = {
      title: 'How listeners work',
      paragraphs: [
        'A listener is an address and port on this machine that serves the running DeepSeek Harness GUI. Other devices connect to it with a browser.',
        'Enter an address on this machine, not the phone or other client: 127.0.0.1 for tailscale serve, a tailnet address, or a LAN address.',
        'Anyone who can reach a listener has owner access, so keep it on loopback or a private network. With no allow rules every address that can reach the port is allowed; rules are IPv4 or IPv6 addresses or CIDRs, and behind tailscale serve every client appears as 127.0.0.1, so use tailnet ACLs.',
      ],
    }
    const assertHelp = () => {
      const help = find(panel.renderer.tree, hasClass('dsh-portal-help'))
      assert.ok(help, 'the page should render the listener help block')
      assert.equal(textOf(find(help, hasClass('dsh-portal-help-title'))), expected.title)
      assert.deepEqual(
        findAll(help, hasClass('dsh-portal-help-text')).map(textOf),
        expected.paragraphs,
        'the help block should render the machine, address, access and allow-rule guidance',
      )
    }

    assertHelp()
    clickButton(panel.renderer.tree, 'Edit listeners')
    await flush()
    assert.ok(find(panel.renderer.tree, hasClass('dsh-portal-editor')))
    assertHelp()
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

test('maps each shared status view to the indicator label and colour tone', async () => {
  const listening = { address: '127.0.0.1', port: 3088, state: 'listening', lastError: null }
  const retrying = { address: '127.0.0.1', port: 3089, state: 'retrying' }
  const failed = { address: '127.0.0.1', port: 3090, state: 'failed' }

  /**
   * @param {{ fetch: (url: unknown, init: any) => Promise<unknown> }} options
   * @param {{ state: string, tone: string, label: string }} expected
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
    },
  )

  await expectIndicatorState(
    { fetch: async () => jsonResponse({ listeners: [listening] }) },
    {
      state: 'active',
      tone: 'success',
      label: 'Portal active',
    },
  )

  await expectIndicatorState(
    { fetch: async () => jsonResponse({ listeners: [listening, retrying] }) },
    {
      state: 'partly-active',
      tone: 'warn',
      label: 'Portal partly active',
    },
  )

  await expectIndicatorState(
    { fetch: async () => jsonResponse({ listeners: [retrying, failed] }) },
    {
      state: 'unavailable',
      tone: 'error',
      label: 'Portal unavailable',
    },
  )

  await expectIndicatorState(
    { fetch: async () => jsonResponse({ listeners: [] }) },
    {
      state: 'not-configured',
      tone: 'neutral',
      label: 'Portal not configured',
    },
  )

  await expectIndicatorState(
    { fetch: async () => notFoundResponse() },
    {
      state: 'status-unavailable',
      tone: 'error',
      label: 'Portal status unavailable',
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
    })

    harness.plugin.statusStore.markRestarting()
    await flush()
    assertIndicator(harness.renderer.tree, {
      state: 'restarting',
      tone: 'warn',
      label: 'Portal restarting',
    })

    mode = 'missing'
    harness.timers.intervals[0].callback()
    await flush()
    assertIndicator(harness.renderer.tree, {
      state: 'restarting',
      tone: 'warn',
      label: 'Portal restarting',
    })

    mode = 'ok'
    harness.timers.intervals[0].callback()
    await flush()
    assertIndicator(harness.renderer.tree, {
      state: 'active',
      tone: 'success',
      label: 'Portal active',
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
    })

    gate.resolve(jsonResponse({ listeners: [listener] }))
    await flush()
    assertIndicator(harness.renderer.tree, {
      state: 'restarting',
      tone: 'warn',
      label: 'Portal restarting',
    })

    harness.timers.intervals[0].callback()
    await flush()
    assertIndicator(harness.renderer.tree, {
      state: 'active',
      tone: 'success',
      label: 'Portal active',
    })
  } finally {
    harness.restore()
  }
})

test('renders the indicator toggle and its details through the injected translator', async () => {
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
    })
    await clickIndicator(harness)
    assertIndicator(harness.renderer.tree, {
      state: 'active',
      tone: 'success',
      label: 'translated:indicatorActive',
      expanded: true,
      detailsLabel: 'translated:indicatorDetailsLabel',
    })
    const details = find(harness.renderer.tree, hasClass('dsh-portal-indicator-details'))
    assert.ok(details)
    assert.equal(
      textOf(find(details, hasClass('dsh-portal-indicator-count'))),
      '1 translated:indicatorListenerSingular',
    )
    assert.ok(textOf(details).includes('translated:stateListening'))
  } finally {
    harness.restore()
  }
})

test('reveals one listener with its singular count and bracketed IPv6 endpoint on click', async () => {
  const listener = { address: '::1', port: 3088, state: 'listening', lastError: null }
  const harness = await mountIndicator({
    fetch: async () => jsonResponse({ listeners: [listener] }),
  })
  try {
    await flush()
    assertIndicator(harness.renderer.tree, {
      state: 'active',
      tone: 'success',
      label: 'Portal active',
    })
    assert.equal(harness.calls.length, 1)

    await clickIndicator(harness)
    assertIndicator(harness.renderer.tree, {
      state: 'active',
      tone: 'success',
      label: 'Portal active',
      expanded: true,
    })
    const details = find(harness.renderer.tree, hasClass('dsh-portal-indicator-details'))
    assert.ok(details)
    assert.equal(textOf(find(details, hasClass('dsh-portal-indicator-count'))), '1 listener')
    const rows = findAll(details, (element) => element.type === 'li')
    assert.equal(rows.length, 1)
    assert.ok(textOf(rows[0]).includes('[::1]:3088'))
    assert.ok(textOf(rows[0]).includes('Listening'))
    assert.equal(harness.calls.length, 1, 'expanding the line should make no request')
    assert.ok(
      harness.calls.every((call) => call.url === '/api/dsh-portal/status'),
      'expanding the line should not read or write the configuration route',
    )

    await clickIndicator(harness)
    assertIndicator(harness.renderer.tree, {
      state: 'active',
      tone: 'success',
      label: 'Portal active',
    })
    assert.equal(harness.calls.length, 1)
  } finally {
    harness.restore()
  }
})

test('reveals the plural listener count and every IPv4 and IPv6 endpoint and state', async () => {
  const listeners = [
    { address: '127.0.0.1', port: 3088, state: 'listening', lastError: null },
    { address: 'fd00::1', port: 3443, state: 'retrying' },
    { address: '100.64.0.7', port: 5000, state: 'failed' },
  ]
  const harness = await mountIndicator({
    fetch: async () => jsonResponse({ listeners }),
  })
  try {
    await flush()
    assertIndicator(harness.renderer.tree, {
      state: 'partly-active',
      tone: 'warn',
      label: 'Portal partly active',
    })
    await clickIndicator(harness)
    assertIndicator(harness.renderer.tree, {
      state: 'partly-active',
      tone: 'warn',
      label: 'Portal partly active',
      expanded: true,
    })
    const details = find(harness.renderer.tree, hasClass('dsh-portal-indicator-details'))
    assert.ok(details)
    assert.equal(textOf(find(details, hasClass('dsh-portal-indicator-count'))), '3 listeners')
    const rows = findAll(details, (element) => element.type === 'li')
    assert.equal(rows.length, 3)
    assert.ok(textOf(rows[0]).includes('127.0.0.1:3088'))
    assert.ok(textOf(rows[0]).includes('Listening'))
    assert.ok(textOf(rows[1]).includes('[fd00::1]:3443'))
    assert.ok(textOf(rows[1]).includes('Retrying'))
    assert.ok(textOf(rows[2]).includes('100.64.0.7:5000'))
    assert.ok(textOf(rows[2]).includes('Failed'))
  } finally {
    harness.restore()
  }
})

test('reports zero listeners after a successful empty reading when expanded', async () => {
  const harness = await mountIndicator({
    fetch: async () => jsonResponse({ listeners: [] }),
  })
  try {
    await flush()
    assertIndicator(harness.renderer.tree, {
      state: 'not-configured',
      tone: 'neutral',
      label: 'Portal not configured',
    })
    await clickIndicator(harness)
    assertIndicator(harness.renderer.tree, {
      state: 'not-configured',
      tone: 'neutral',
      label: 'Portal not configured',
      expanded: true,
    })
    const details = find(harness.renderer.tree, hasClass('dsh-portal-indicator-details'))
    assert.ok(details)
    assert.equal(textOf(find(details, hasClass('dsh-portal-indicator-count'))), '0 listeners')
    assert.ok(textOf(details).includes('No listeners configured.'))
    assert.equal(findAll(details, (element) => element.type === 'li').length, 0)
  } finally {
    harness.restore()
  }
})

test('says listener details are not available yet while the first reading is loading', async () => {
  const gate = createGate()
  const harness = await mountIndicator({
    fetch: (_url, init) => {
      init.signal.addEventListener('abort', () => gate.reject(new Error('aborted')), { once: true })
      return gate.promise
    },
  })
  try {
    await flush()
    assertIndicator(harness.renderer.tree, {
      state: 'loading',
      tone: 'neutral',
      label: 'Portal checking status',
    })
    await clickIndicator(harness)
    assertIndicator(harness.renderer.tree, {
      state: 'loading',
      tone: 'neutral',
      label: 'Portal checking status',
      expanded: true,
    })
    const details = find(harness.renderer.tree, hasClass('dsh-portal-indicator-details'))
    assert.ok(details)
    assert.equal(textOf(details), 'Listener details are not available yet.')
    assert.equal(textOf(details).includes('0 listeners'), false)
    assert.equal(findAll(details, (element) => element.type === 'li').length, 0)
  } finally {
    harness.restore()
  }
})

test('says listener details are not available yet when the first reading fails or is missing', async () => {
  for (const fetch of [
    async () => notFoundResponse(),
    async () => {
      throw new TypeError('network is down')
    },
  ]) {
    const harness = await mountIndicator({ fetch })
    try {
      await flush()
      assertIndicator(harness.renderer.tree, {
        state: 'status-unavailable',
        tone: 'error',
        label: 'Portal status unavailable',
      })
      await clickIndicator(harness)
      assertIndicator(harness.renderer.tree, {
        state: 'status-unavailable',
        tone: 'error',
        label: 'Portal status unavailable',
        expanded: true,
      })
      const details = find(harness.renderer.tree, hasClass('dsh-portal-indicator-details'))
      assert.ok(details)
      assert.equal(textOf(details), 'Listener details are not available yet.')
      assert.equal(textOf(details).includes('0 listeners'), false)
    } finally {
      harness.restore()
    }
  }
})

test('keeps the last-good listener details with the stale wording after a failed refresh', async () => {
  await withFixedNow(FIXED_NOW, async () => {
    const listener = { address: '127.0.0.1', port: 3088, state: 'listening', lastError: null }
    let failing = false
    const harness = await mountIndicator({
      fetch: async () => {
        if (failing) throw new TypeError('network is down')
        return jsonResponse({ listeners: [listener] })
      },
    })
    try {
      await flush()
      failing = true
      harness.timers.intervals[0].callback()
      await flush()
      assert.equal(harness.plugin.statusStore.view().stale, true)
      assertIndicator(harness.renderer.tree, {
        state: 'active',
        tone: 'success',
        label: 'Portal active',
      })
      await clickIndicator(harness)
      assertIndicator(harness.renderer.tree, {
        state: 'active',
        tone: 'success',
        label: 'Portal active',
        expanded: true,
      })
      const details = find(harness.renderer.tree, hasClass('dsh-portal-indicator-details'))
      assert.ok(details)
      const text = textOf(details)
      assert.ok(text.includes(expectedStaleLine(FIXED_NOW)))
      assert.ok(text.includes('1 listener'))
      assert.ok(text.includes('127.0.0.1:3088'))
      assert.ok(text.includes('Listening'))
    } finally {
      harness.restore()
    }
  })
})

test('does not present old listeners as current while restarting', async () => {
  const listener = { address: '127.0.0.1', port: 3088, state: 'listening', lastError: null }
  const harness = await mountIndicator({
    fetch: async () => jsonResponse({ listeners: [listener] }),
  })
  try {
    await flush()
    await clickIndicator(harness)
    assert.ok(
      textOf(find(harness.renderer.tree, hasClass('dsh-portal-indicator-details'))).includes(
        '127.0.0.1:3088',
      ),
    )

    harness.plugin.statusStore.markRestarting()
    await flush()
    assertIndicator(harness.renderer.tree, {
      state: 'restarting',
      tone: 'warn',
      label: 'Portal restarting',
      expanded: true,
    })
    let details = find(harness.renderer.tree, hasClass('dsh-portal-indicator-details'))
    assert.equal(textOf(details), 'Listener details are not available yet.')
    assert.equal(textOf(details).includes('127.0.0.1:3088'), false)
    assert.equal(textOf(details).includes('1 listener'), false)

    await clickIndicator(harness)
    assertIndicator(harness.renderer.tree, {
      state: 'restarting',
      tone: 'warn',
      label: 'Portal restarting',
    })
    await clickIndicator(harness)
    details = find(harness.renderer.tree, hasClass('dsh-portal-indicator-details'))
    assert.equal(textOf(details), 'Listener details are not available yet.')

    harness.timers.intervals[0].callback()
    await flush()
    assertIndicator(harness.renderer.tree, {
      state: 'active',
      tone: 'success',
      label: 'Portal active',
      expanded: true,
    })
    details = find(harness.renderer.tree, hasClass('dsh-portal-indicator-details'))
    assert.ok(textOf(details).includes('1 listener'))
    assert.ok(textOf(details).includes('127.0.0.1:3088'))
  } finally {
    harness.restore()
  }
})

test('toggles the indicator from the keyboard with Enter and Space', async () => {
  const listener = { address: '127.0.0.1', port: 3088, state: 'listening', lastError: null }
  const harness = await mountIndicator({
    fetch: async () => jsonResponse({ listeners: [listener] }),
  })
  try {
    await flush()
    assert.equal(await pressIndicatorKey(harness, 'a'), false)
    assertIndicator(harness.renderer.tree, {
      state: 'active',
      tone: 'success',
      label: 'Portal active',
    })

    assert.equal(await pressIndicatorKey(harness, 'Enter'), true)
    assertIndicator(harness.renderer.tree, {
      state: 'active',
      tone: 'success',
      label: 'Portal active',
      expanded: true,
    })
    assert.ok(
      textOf(find(harness.renderer.tree, hasClass('dsh-portal-indicator-details'))).includes(
        '127.0.0.1:3088',
      ),
    )

    assert.equal(await pressIndicatorKey(harness, 'Enter'), true)
    assertIndicator(harness.renderer.tree, {
      state: 'active',
      tone: 'success',
      label: 'Portal active',
    })

    assert.equal(await pressIndicatorKey(harness, ' '), true)
    assertIndicator(harness.renderer.tree, {
      state: 'active',
      tone: 'success',
      label: 'Portal active',
      expanded: true,
    })
    assert.equal(harness.calls.length, 1, 'keyboard toggling should make no request')
  } finally {
    harness.restore()
  }
})

test('renders the indicator as an accessible toggle without touching the Settings DOM or navigation APIs', async () => {
  const harness = await mountIndicator()
  try {
    await flush()
    const tree = harness.renderer.tree
    const root = find(tree, hasClass('dsh-portal-indicator'))
    assert.ok(root)
    assert.equal(root.props.role, 'status')
    assert.equal(root.props.onClick, undefined)
    assert.equal(root.props.tabIndex, undefined)
    const toggle = indicatorToggle(tree)
    assert.equal(toggle.type, 'button')
    assert.equal(toggle.props['aria-expanded'], 'false')
    assert.equal(toggle.props['aria-label'], 'Portal not configured')
    assert.equal(typeof toggle.props['aria-controls'], 'string')
    assert.equal(
      textOf(find(toggle, hasClass('dsh-portal-indicator-label'))),
      'Portal not configured',
    )
    assert.equal(find(tree, hasClass('dsh-portal-indicator-details')), null)
    assert.equal(findAll(tree, (element) => element.type === 'a').length, 0)
  } finally {
    harness.restore()
  }

  assert.doesNotMatch(source, /document\.querySelector/)
  assert.doesNotMatch(source, /settings\.(?:launcher|notice|open)/)
  assert.doesNotMatch(source, /selectPanel/)
  assert.doesNotMatch(source, /openSettings/)
  assert.doesNotMatch(source, /window\.open/)
  assert.doesNotMatch(source, /location\./)
  assert.doesNotMatch(source, /history\./)
})

test('maps every indicator tone to a host theme token and styles the toggle and details with theme tokens', () => {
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
    /\.dsh-portal-indicator-toggle:focus-visible\s*\{[^}]*--dsw-alias-state-business-primary/,
  )
  assert.match(source, /\.dsh-portal-indicator-toggle\s*\{[^}]*flex: 1 1 100%/)
  assert.match(source, /\.dsh-portal-indicator-details\s*\{[^}]*--dsw-alias-label-tertiary/)
  assert.match(source, /\.dsh-portal-indicator-target\s*\{[^}]*--dsw-alias-label-secondary/)
  assert.match(source, /\.dsh-portal-indicator-listener-state\s*\{[^}]*--dsw-alias-label-tertiary/)
  assert.doesNotMatch(source, /dsh-portal-indicator-detail(?!s)/)
})

test('enters edit mode with a loading state and renders the labelled listener form', async () => {
  const gate = createGate()
  const calls = []
  const config = {
    listeners: [{ address: '127.0.0.1', port: 3088, allow: ['100.64.0.0/10'] }],
    canEdit: true,
  }
  const panel = await mountPanel({
    fetch: (url, init) => {
      calls.push({ url, init })
      if (url === '/api/dsh-portal/config') return gate.promise
      return jsonResponse({
        listeners: [{ address: '127.0.0.1', port: 3088, state: 'listening', lastError: null }],
      })
    },
  })
  try {
    await flush()
    clickButton(panel.renderer.tree, 'Edit listeners')
    await flush()
    const editor = find(panel.renderer.tree, hasClass('dsh-portal-editor'))
    assert.ok(editor, 'entering edit mode should render the editor')
    assert.equal(
      textOf(find(editor, hasClass('dsh-portal-editor-message'))),
      'Loading listener configuration...',
    )
    assert.equal(calls.filter((call) => call.url === '/api/dsh-portal/config').length, 1)
    assert.ok(
      find(panel.renderer.tree, hasClass('dsh-portal-target')),
      'the read-only view should remain visible while the configuration loads',
    )

    gate.resolve(jsonHttpResponse(config))
    await flush()
    const fieldset = fieldsetByLegend(panel.renderer.tree, 'Listener 1')
    assert.ok(fieldset, 'the form should render one labelled listener fieldset')
    assert.equal(inputByLabel(fieldset, 'Address').props.value, '127.0.0.1')
    assert.equal(inputByLabel(fieldset, 'Port').props.value, '3088')
    assert.ok(textOf(fieldset).includes('Allowed clients'))
    assert.equal(inputByLabel(fieldset, 'Rule 1').props.value, '100.64.0.0/10')
    assert.equal(inputByLabel(fieldset, 'Use TLS (HTTPS)').props.checked, false)
    assert.ok(buttonByText(panel.renderer.tree, 'Add listener'))
    assert.ok(buttonByText(panel.renderer.tree, 'Reload'))
    assert.ok(buttonByText(panel.renderer.tree, 'Cancel'))
    assert.equal(buttonByText(panel.renderer.tree, 'Save').props.disabled, true)
    assert.ok(textOf(panel.renderer.tree).includes('Saving restarts the Portal.'))
    for (const element of findAll(
      panel.renderer.tree,
      (child) => typeof child.props.onClick === 'function',
    )) {
      assert.equal(element.type, 'button', 'every click action should be a native button')
    }
    for (const element of findAll(
      panel.renderer.tree,
      (child) => typeof child.props.onChange === 'function',
    )) {
      assert.equal(element.type, 'input', 'every form control should be a native input')
    }
    for (const input of findAll(panel.renderer.tree, (child) => child.type === 'input')) {
      assert.ok(
        find(
          panel.renderer.tree,
          (child) => child.type === 'label' && child.props.htmlFor === input.props.id,
        ),
        'every input should have a label',
      )
    }
  } finally {
    panel.restore()
  }
})

test('shows the address hint in the edit form and keeps the Address input labelled', async () => {
  const router = createScriptedFetch({
    config: { listeners: [{ address: '127.0.0.1', port: 3088 }], canEdit: true },
    status: [{ address: '127.0.0.1', port: 3088, state: 'listening', lastError: null }],
  })
  const panel = await mountPanel({ fetch: router.handler })
  try {
    await flush()
    clickButton(panel.renderer.tree, 'Edit listeners')
    await flush()
    const fieldset = fieldsetByLegend(panel.renderer.tree, 'Listener 1')
    assert.ok(fieldset, 'the edit form should render the listener fieldset')
    const address = inputByLabel(fieldset, 'Address')
    const field = find(
      fieldset,
      (element) =>
        element.type === 'div' &&
        typeof element.props.className === 'string' &&
        element.props.className.split(' ').includes('dsh-portal-field') &&
        find(element, (child) => child.type === 'input' && child.props.id === address.props.id) !==
          null,
    )
    assert.ok(field, 'the Address input should sit inside its own field wrapper')
    const label = find(field, (element) => element.type === 'label')
    assert.ok(label, 'the Address field should render a label')
    assert.equal(textOf(label), 'Address')
    assert.equal(
      label.props.htmlFor,
      address.props.id,
      'the label should stay associated with the input',
    )
    assert.equal(
      textOf(find(field, hasClass('dsh-portal-field-hint'))),
      'An address on this machine, for example 127.0.0.1, a tailnet address or a LAN address.',
    )
  } finally {
    panel.restore()
  }
})

test('shows distinct read-only reasons and configuration read failures beside the read-only view', async () => {
  const status = [{ address: '127.0.0.1', port: 3088, state: 'listening', lastError: null }]

  /**
   * @param {{ config?: Record<string, unknown>, configError?: 'missing' | 'throw' | null }} options
   * @param {RegExp} expected
   */
  async function expectEditorCopy(options, expected) {
    const router = createScriptedFetch({ ...options, status })
    const panel = await mountPanel({ fetch: router.handler })
    try {
      await flush()
      clickButton(panel.renderer.tree, 'Edit listeners')
      await flush()
      const copy = textOf(find(panel.renderer.tree, hasClass('dsh-portal-editor-message')))
      assert.match(copy, expected)
      assert.ok(
        find(panel.renderer.tree, hasClass('dsh-portal-target')),
        'the read-only view should stay usable',
      )
      clickButton(panel.renderer.tree, 'Close')
      await flush()
      assert.equal(find(panel.renderer.tree, hasClass('dsh-portal-editor')), null)
      assert.ok(buttonByText(panel.renderer.tree, 'Edit listeners'))
    } finally {
      panel.restore()
    }
  }

  await expectEditorCopy(
    { config: { listeners: [], canEdit: false, reason: 'missing-editor' } },
    /does not provide a configuration editor/,
  )
  await expectEditorCopy(
    { config: { listeners: [], canEdit: false, reason: 'missing-entry' } },
    /running plugin entry is unavailable/,
  )
  await expectEditorCopy(
    { config: { listeners: [], canEdit: false, reason: 'other' } },
    /Listener editing is unavailable on this Host/,
  )
  await expectEditorCopy({ configError: 'missing' }, /configuration route is not available/)
  await expectEditorCopy({ configError: 'throw' }, /could not be loaded/)
})

test('tracks dirty state, shows unsaved changes and discards the draft on Cancel', async () => {
  const baseline = {
    listeners: [{ address: '127.0.0.1', port: 3088, allow: ['100.64.0.0/10'] }],
    canEdit: true,
  }
  const router = createScriptedFetch({
    config: baseline,
    status: [{ address: '127.0.0.1', port: 3088, state: 'listening', lastError: null }],
  })
  const panel = await mountPanel({ fetch: router.handler })
  try {
    await flush()
    clickButton(panel.renderer.tree, 'Edit listeners')
    await flush()
    assert.equal(buttonByText(panel.renderer.tree, 'Save').props.disabled, true)
    let fieldset = fieldsetByLegend(panel.renderer.tree, 'Listener 1')
    changeInput(inputByLabel(fieldset, 'Address'), '127.0.0.2')
    await flush()
    assert.equal(buttonByText(panel.renderer.tree, 'Save').props.disabled, false)
    assert.ok(textOf(panel.renderer.tree).includes('Unsaved changes'))
    clickButton(panel.renderer.tree, 'Cancel')
    await flush()
    assert.equal(find(panel.renderer.tree, hasClass('dsh-portal-editor')), null)
    assert.equal(router.calls.configPosts.length, 0)

    clickButton(panel.renderer.tree, 'Edit listeners')
    await flush()
    fieldset = fieldsetByLegend(panel.renderer.tree, 'Listener 1')
    assert.equal(inputByLabel(fieldset, 'Address').props.value, '127.0.0.1')
    assert.equal(router.calls.configGets.length, 2)
  } finally {
    panel.restore()
  }
})

test('saves the edited listeners with the baseline, omits an empty allowlist and adds a TLS listener', async () => {
  const baselineListeners = [{ address: '127.0.0.1', port: 3088, allow: ['100.64.0.0/10'] }]
  const router = createScriptedFetch({
    config: { listeners: baselineListeners, canEdit: true },
    status: [{ address: '127.0.0.1', port: 3088, state: 'listening', lastError: null }],
    post: (body) => jsonHttpResponse({ saved: true, listeners: body.listeners }),
  })
  const panel = await mountPanel({ fetch: router.handler })
  try {
    await flush()
    clickButton(panel.renderer.tree, 'Edit listeners')
    await flush()
    clickButton(fieldsetByLegend(panel.renderer.tree, 'Listener 1'), 'Remove rule')
    await flush()
    const first = fieldsetByLegend(panel.renderer.tree, 'Listener 1')
    assert.ok(textOf(first).includes('All addresses'))

    clickButton(panel.renderer.tree, 'Add listener')
    await flush()
    const added = fieldsetByLegend(panel.renderer.tree, 'Listener 2')
    assert.ok(added, 'the form should add a second listener')
    changeInput(inputByLabel(added, 'Address'), '100.64.0.9')
    changeInput(inputByLabel(added, 'Port'), '8443')
    changeCheckbox(inputByLabel(added, 'Use TLS (HTTPS)'), true)
    await flush()
    const updated = fieldsetByLegend(panel.renderer.tree, 'Listener 2')
    changeInput(inputByLabel(updated, 'TLS certificate file'), '/etc/portal-cert.pem')
    changeInput(inputByLabel(updated, 'TLS private key file'), '/etc/portal-key.pem')
    await flush()
    assert.equal(find(panel.renderer.tree, hasClass('dsh-portal-confirm')), null)
    assert.ok(textOf(panel.renderer.tree).includes('Saving restarts the Portal.'))

    clickButton(panel.renderer.tree, 'Save')
    await flush()
    assert.equal(router.calls.configPosts.length, 1)
    const post = router.calls.configPosts[0]
    assert.equal(post.init.method, 'POST')
    assert.equal(post.init.headers['content-type'], 'application/json')
    assert.deepEqual(post.body, {
      listeners: [
        { address: '127.0.0.1', port: 3088 },
        {
          address: '100.64.0.9',
          port: 8443,
          tls: { certFile: '/etc/portal-cert.pem', keyFile: '/etc/portal-key.pem' },
        },
      ],
      base: baselineListeners,
    })
    assert.equal(Object.hasOwn(post.body.listeners[0], 'allow'), false)
    assert.equal(buttonByText(panel.renderer.tree, 'Save').props.disabled, true)
    assert.ok(textOf(panel.renderer.tree).includes('The Portal is restarting'))

    panel.timers.intervals[0].callback()
    await flush()
  } finally {
    panel.restore()
  }
})

test('confirms a rebind inline and sends the save only after confirmation', async () => {
  const baselineListeners = [{ address: '127.0.0.1', port: 3088 }]
  const router = createScriptedFetch({
    config: { listeners: baselineListeners, canEdit: true },
    status: [{ address: '127.0.0.1', port: 3088, state: 'listening', lastError: null }],
    post: (body) => jsonHttpResponse({ saved: true, listeners: body.listeners }),
  })
  const panel = await mountPanel({ fetch: router.handler })
  try {
    await flush()
    clickButton(panel.renderer.tree, 'Edit listeners')
    await flush()
    let fieldset = fieldsetByLegend(panel.renderer.tree, 'Listener 1')
    changeInput(inputByLabel(fieldset, 'Port'), '3089')
    await flush()
    clickButton(panel.renderer.tree, 'Save')
    await flush()
    let confirm = find(panel.renderer.tree, hasClass('dsh-portal-confirm'))
    assert.ok(confirm, 'a rebind should open the inline confirmation')
    assert.ok(textOf(confirm).includes('127.0.0.1:3088 to 127.0.0.1:3089'))
    assert.ok(textOf(confirm).includes('Saving restarts the Portal.'))
    assert.equal(router.calls.configPosts.length, 0)

    clickButton(confirm, 'Cancel')
    await flush()
    assert.equal(find(panel.renderer.tree, hasClass('dsh-portal-confirm')), null)
    assert.equal(router.calls.configPosts.length, 0)
    fieldset = fieldsetByLegend(panel.renderer.tree, 'Listener 1')
    assert.equal(inputByLabel(fieldset, 'Port').props.value, '3089')

    clickButton(panel.renderer.tree, 'Save')
    await flush()
    confirm = find(panel.renderer.tree, hasClass('dsh-portal-confirm'))
    assert.ok(confirm)
    clickButton(confirm, 'Save and restart')
    await flush()
    assert.equal(router.calls.configPosts.length, 1)
    assert.deepEqual(router.calls.configPosts[0].body.listeners, [
      { address: '127.0.0.1', port: 3089 },
    ])

    panel.timers.intervals[0].callback()
    await flush()
  } finally {
    panel.restore()
  }
})

test('confirms a listener removal and saves the remaining listeners', async () => {
  const baselineListeners = [
    { address: '127.0.0.1', port: 3088 },
    { address: '100.64.0.5', port: 4443 },
  ]
  const router = createScriptedFetch({
    config: { listeners: baselineListeners, canEdit: true },
    status: [
      { address: '127.0.0.1', port: 3088, state: 'listening', lastError: null },
      { address: '100.64.0.5', port: 4443, state: 'listening', lastError: null },
    ],
    post: (body) => jsonHttpResponse({ saved: true, listeners: body.listeners }),
  })
  const panel = await mountPanel({ fetch: router.handler })
  try {
    await flush()
    clickButton(panel.renderer.tree, 'Edit listeners')
    await flush()
    clickButton(fieldsetByLegend(panel.renderer.tree, 'Listener 2'), 'Remove listener')
    await flush()
    clickButton(panel.renderer.tree, 'Save')
    await flush()
    const confirm = find(panel.renderer.tree, hasClass('dsh-portal-confirm'))
    assert.ok(confirm)
    assert.ok(textOf(confirm).includes('Removing listeners: 100.64.0.5:4443'))
    assert.ok(textOf(confirm).includes('Saving restarts the Portal.'))
    assert.equal(router.calls.configPosts.length, 0)
    clickButton(confirm, 'Save and restart')
    await flush()
    assert.equal(router.calls.configPosts.length, 1)
    assert.deepEqual(router.calls.configPosts[0].body.listeners, [
      { address: '127.0.0.1', port: 3088 },
    ])

    panel.timers.intervals[0].callback()
    await flush()
  } finally {
    panel.restore()
  }
})

test('confirms a TLS change and omits tls when the toggle is off', async () => {
  const baselineListeners = [
    {
      address: '100.64.0.5',
      port: 4443,
      tls: { certFile: '/old/cert.pem', keyFile: '/old/key.pem' },
    },
  ]
  const router = createScriptedFetch({
    config: { listeners: baselineListeners, canEdit: true },
    status: [{ address: '100.64.0.5', port: 4443, state: 'listening', lastError: null }],
    post: (body) => jsonHttpResponse({ saved: true, listeners: body.listeners }),
  })
  const panel = await mountPanel({ fetch: router.handler })
  try {
    await flush()
    clickButton(panel.renderer.tree, 'Edit listeners')
    await flush()
    const fieldset = fieldsetByLegend(panel.renderer.tree, 'Listener 1')
    changeCheckbox(inputByLabel(fieldset, 'Use TLS (HTTPS)'), false)
    await flush()
    clickButton(panel.renderer.tree, 'Save')
    await flush()
    const confirm = find(panel.renderer.tree, hasClass('dsh-portal-confirm'))
    assert.ok(confirm)
    assert.ok(textOf(confirm).includes('Changing TLS settings on: 100.64.0.5:4443'))
    assert.equal(router.calls.configPosts.length, 0)
    clickButton(confirm, 'Save and restart')
    await flush()
    assert.equal(router.calls.configPosts.length, 1)
    assert.deepEqual(router.calls.configPosts[0].body.listeners, [
      { address: '100.64.0.5', port: 4443 },
    ])
    assert.equal(Object.hasOwn(router.calls.configPosts[0].body.listeners[0], 'tls'), false)

    panel.timers.intervals[0].callback()
    await flush()
  } finally {
    panel.restore()
  }
})

test('requires both TLS paths and moves focus to the first invalid field', async () => {
  const router = createScriptedFetch({
    config: {
      listeners: [{ address: '127.0.0.1', port: 3088 }],
      canEdit: true,
    },
    status: [{ address: '127.0.0.1', port: 3088, state: 'listening', lastError: null }],
  })
  const panel = await mountPanel({ fetch: router.handler })
  try {
    await flush()
    clickButton(panel.renderer.tree, 'Edit listeners')
    await flush()
    let fieldset = fieldsetByLegend(panel.renderer.tree, 'Listener 1')
    changeCheckbox(inputByLabel(fieldset, 'Use TLS (HTTPS)'), true)
    await flush()
    panel.renderer.focused.length = 0
    clickButton(panel.renderer.tree, 'Save')
    await flush()
    assert.equal(router.calls.configPosts.length, 0)
    const alert = find(panel.renderer.tree, (element) => element.props.role === 'alert')
    assert.ok(alert, 'a validation failure should render an alert')
    assert.equal(textOf(alert), 'Check the highlighted fields and try again.')
    fieldset = fieldsetByLegend(panel.renderer.tree, 'Listener 1')
    const cert = inputByLabel(fieldset, 'TLS certificate file')
    const key = inputByLabel(fieldset, 'TLS private key file')
    assert.equal(cert.props['aria-invalid'], 'true')
    assert.equal(key.props['aria-invalid'], 'true')
    assert.equal(cert.props['aria-describedby'], `${cert.props.id}-error`)
    assert.equal(key.props['aria-describedby'], `${key.props.id}-error`)
    assert.equal(
      textOf(find(fieldset, (element) => element.props.id === `${cert.props.id}-error`)),
      'Enter the TLS certificate file path.',
    )
    assert.equal(
      textOf(find(fieldset, (element) => element.props.id === `${key.props.id}-error`)),
      'Enter the TLS key file path.',
    )
    assert.equal(panel.renderer.focused.at(-1).props.id, cert.props.id)

    changeInput(cert, '/etc/portal-cert.pem')
    await flush()
    panel.renderer.focused.length = 0
    clickButton(panel.renderer.tree, 'Save')
    await flush()
    assert.equal(router.calls.configPosts.length, 0)
    fieldset = fieldsetByLegend(panel.renderer.tree, 'Listener 1')
    const updatedCert = inputByLabel(fieldset, 'TLS certificate file')
    const updatedKey = inputByLabel(fieldset, 'TLS private key file')
    assert.equal(updatedCert.props['aria-invalid'], undefined)
    assert.equal(updatedKey.props['aria-invalid'], 'true')
    assert.equal(panel.renderer.focused.at(-1).props.id, updatedKey.props.id)
  } finally {
    panel.restore()
  }
})

test('maps Host field errors back to inputs or the listener card and keeps the draft', async () => {
  const baselineListeners = [{ address: '127.0.0.1', port: 3088 }]
  const generalError = {
    error: {
      code: 'invalid-config',
      message: 'The listener configuration is invalid.',
      fields: {},
    },
  }
  const router = createScriptedFetch({
    config: { listeners: baselineListeners, canEdit: true },
    status: [{ address: '127.0.0.1', port: 3088, state: 'listening', lastError: null }],
    post: () =>
      jsonHttpResponse(
        {
          error: {
            code: 'invalid-config',
            message: generalError.error.message,
            fields: {
              'listeners[1].address':
                'listeners[1].address must be a concrete IPv4 or IPv6 literal',
              'listeners[1].port': 'listeners[1].port must be an integer between 1 and 65535',
              'listeners[1].allow[0]':
                'listeners[1].allow[0] must be an IPv4 or IPv6 address or CIDR',
              'listeners[1].tls.certFile': 'TLS certificate file is not readable',
              'listeners[1].tls.keyFile': 'TLS key file is not readable',
            },
          },
        },
        400,
      ),
  })
  const panel = await mountPanel({ fetch: router.handler })
  try {
    await flush()
    clickButton(panel.renderer.tree, 'Edit listeners')
    await flush()
    clickButton(panel.renderer.tree, 'Add listener')
    await flush()
    let added = fieldsetByLegend(panel.renderer.tree, 'Listener 2')
    changeInput(inputByLabel(added, 'Address'), 'not-an-address')
    changeInput(inputByLabel(added, 'Port'), '3089')
    clickButton(added, 'Add rule')
    await flush()
    added = fieldsetByLegend(panel.renderer.tree, 'Listener 2')
    changeInput(inputByLabel(added, 'Rule 1'), 'not-a-rule')
    changeCheckbox(inputByLabel(added, 'Use TLS (HTTPS)'), true)
    await flush()
    added = fieldsetByLegend(panel.renderer.tree, 'Listener 2')
    changeInput(inputByLabel(added, 'TLS certificate file'), '/bad/cert.pem')
    changeInput(inputByLabel(added, 'TLS private key file'), '/bad/key.pem')
    await flush()
    panel.renderer.focused.length = 0
    clickButton(panel.renderer.tree, 'Save')
    await flush()
    assert.equal(router.calls.configPosts.length, 1)

    added = fieldsetByLegend(panel.renderer.tree, 'Listener 2')
    const alert = find(panel.renderer.tree, (element) => element.props.role === 'alert')
    assert.ok(alert)
    assert.ok(textOf(alert).includes('The listener configuration is invalid.'))
    assert.equal(inputByLabel(added, 'Address').props.value, 'not-an-address')
    assert.equal(inputByLabel(added, 'Port').props.value, '3089')
    for (const [label, message] of [
      ['Address', 'concrete IPv4 or IPv6 literal'],
      ['Port', 'integer between 1 and 65535'],
      ['Rule 1', 'IPv4 or IPv6 address or CIDR'],
      ['TLS certificate file', 'TLS certificate file is not readable'],
      ['TLS private key file', 'TLS key file is not readable'],
    ]) {
      const input = inputByLabel(added, label)
      assert.equal(input.props['aria-invalid'], 'true', `${label} should be marked invalid`)
      const descriptionId = input.props['aria-describedby']
      assert.ok(descriptionId, `${label} should describe its error`)
      assert.ok(
        textOf(find(added, (element) => element.props.id === descriptionId)).includes(message),
        `${label} should show its Host error`,
      )
    }
    assert.equal(panel.renderer.focused.at(-1).props.id, inputByLabel(added, 'Address').props.id)

    router.state.post = () =>
      jsonHttpResponse(
        {
          error: {
            code: 'invalid-config',
            message: 'The listener configuration is invalid.',
            fields: {
              'listeners[1]':
                'listeners[1] duplicates listeners[0]: address and port 127.0.0.1:3088 are already configured',
            },
          },
        },
        400,
      )
    panel.renderer.focused.length = 0
    clickButton(panel.renderer.tree, 'Save')
    await flush()
    added = fieldsetByLegend(panel.renderer.tree, 'Listener 2')
    const cardErrorId = added.props['aria-describedby']
    assert.equal(added.props['aria-invalid'], 'true')
    assert.ok(
      textOf(find(added, (element) => element.props.id === cardErrorId)).includes('duplicates'),
    )
    assert.equal(panel.renderer.focused.at(-1), added)
    assert.equal(inputByLabel(added, 'Address').props.value, 'not-an-address')
  } finally {
    panel.restore()
  }
})

test('gives distinct copy and next steps for override, conflict and activation failures', async () => {
  const cases = [
    [
      'overridden',
      409,
      'is overridden by a higher layer',
      'Change the listeners in that higher layer, then Reload.',
    ],
    [
      'conflict',
      409,
      'changed since this form loaded it',
      'Reload to load the current configuration before saving again.',
    ],
    [
      'activation-failed',
      422,
      'could not activate the new listeners',
      'Check the Host log, adjust the listeners and try again.',
    ],
  ]
  for (const [code, status, summary, nextStep] of cases) {
    const router = createScriptedFetch({
      config: {
        listeners: [{ address: '127.0.0.1', port: 3088, allow: ['100.64.0.0/10'] }],
        canEdit: true,
      },
      status: [{ address: '127.0.0.1', port: 3088, state: 'listening', lastError: null }],
      post: () => jsonHttpResponse({ error: { code, message: 'Host message' } }, status),
    })
    const panel = await mountPanel({ fetch: router.handler })
    try {
      await flush()
      clickButton(panel.renderer.tree, 'Edit listeners')
      await flush()
      const fieldset = fieldsetByLegend(panel.renderer.tree, 'Listener 1')
      changeInput(inputByLabel(fieldset, 'Rule 1'), '100.64.0.0/8')
      await flush()
      clickButton(panel.renderer.tree, 'Save')
      await flush()
      assert.equal(router.calls.configPosts.length, 1)
      const alert = find(panel.renderer.tree, (element) => element.props.role === 'alert')
      assert.ok(alert, `${code} should render an alert`)
      assert.ok(textOf(alert).includes(summary), `${code} should have its own summary`)
      assert.ok(textOf(alert).includes(nextStep), `${code} should name the next step`)
      assert.equal(
        inputByLabel(fieldsetByLegend(panel.renderer.tree, 'Listener 1'), 'Rule 1').props.value,
        '100.64.0.0/8',
        `${code} should keep the draft`,
      )
    } finally {
      panel.restore()
    }
  }
})

test('offers Reload after a conflict and loads the newer configuration without overwriting it', async () => {
  const baselineListeners = [{ address: '127.0.0.1', port: 3088, allow: ['100.64.0.0/10'] }]
  const newerListeners = [
    { address: '127.0.0.1', port: 3088, allow: ['100.64.0.0/10'] },
    { address: '100.64.0.7', port: 5000 },
  ]
  const router = createScriptedFetch({
    config: { listeners: baselineListeners, canEdit: true },
    status: [{ address: '127.0.0.1', port: 3088, state: 'listening', lastError: null }],
    post: () =>
      jsonHttpResponse({ error: { code: 'conflict', message: 'The configuration changed.' } }, 409),
  })
  const panel = await mountPanel({ fetch: router.handler })
  try {
    await flush()
    clickButton(panel.renderer.tree, 'Edit listeners')
    await flush()
    let fieldset = fieldsetByLegend(panel.renderer.tree, 'Listener 1')
    changeInput(inputByLabel(fieldset, 'Rule 1'), '100.64.0.0/8')
    await flush()
    clickButton(panel.renderer.tree, 'Save')
    await flush()
    assert.ok(find(panel.renderer.tree, (element) => element.props.role === 'alert'))
    assert.equal(router.calls.configPosts.length, 1)
    assert.equal(fieldsetByLegend(panel.renderer.tree, 'Listener 2'), null)
    assert.equal(
      inputByLabel(fieldsetByLegend(panel.renderer.tree, 'Listener 1'), 'Rule 1').props.value,
      '100.64.0.0/8',
    )

    router.state.config = { listeners: newerListeners, canEdit: true }
    router.state.status = [
      { address: '127.0.0.1', port: 3088, state: 'listening', lastError: null },
      { address: '100.64.0.7', port: 5000, state: 'listening', lastError: null },
    ]
    clickButton(panel.renderer.tree, 'Reload')
    await flush()
    assert.equal(router.calls.configGets.length, 2)
    assert.equal(router.calls.configPosts.length, 1)
    assert.equal(
      find(panel.renderer.tree, (element) => element.props.role === 'alert'),
      null,
    )
    fieldset = fieldsetByLegend(panel.renderer.tree, 'Listener 2')
    assert.ok(fieldset, 'Reload should show the newer configuration')
    assert.equal(inputByLabel(fieldset, 'Address').props.value, '100.64.0.7')
    assert.equal(buttonByText(panel.renderer.tree, 'Save').props.disabled, true)
  } finally {
    panel.restore()
  }
})

test('keeps Refresh on the status reading and refreshes the configuration on Reload', async () => {
  const router = createScriptedFetch({
    config: { listeners: [{ address: '127.0.0.1', port: 3088 }], canEdit: true },
    status: [{ address: '127.0.0.1', port: 3088, state: 'listening', lastError: null }],
  })
  const panel = await mountPanel({ fetch: router.handler })
  try {
    await flush()
    clickButton(panel.renderer.tree, 'Edit listeners')
    await flush()
    const configGets = router.calls.configGets.length
    const statusGets = router.calls.statusGets.length
    clickButton(panel.renderer.tree, 'Refresh')
    await flush()
    assert.equal(router.calls.configGets.length, configGets)
    assert.equal(router.calls.statusGets.length, statusGets + 1)
    clickButton(panel.renderer.tree, 'Reload')
    await flush()
    assert.equal(router.calls.configGets.length, configGets + 1)
    assert.equal(router.calls.statusGets.length, statusGets + 2)
  } finally {
    panel.restore()
  }
})

test('keeps live state on unchanged saved rows and marks new or changed rows pending', async () => {
  const baselineListeners = [
    { address: '127.0.0.1', port: 3088 },
    { address: '127.0.0.1', port: 3090 },
  ]
  const router = createScriptedFetch({
    config: { listeners: baselineListeners, canEdit: true },
    status: [
      { address: '127.0.0.1', port: 3088, state: 'listening', lastError: null },
      { address: '127.0.0.1', port: 3090, state: 'retrying', lastError: null },
    ],
  })
  const panel = await mountPanel({ fetch: router.handler })
  try {
    await flush()
    clickButton(panel.renderer.tree, 'Edit listeners')
    await flush()
    let first = fieldsetByLegend(panel.renderer.tree, 'Listener 1')
    let second = fieldsetByLegend(panel.renderer.tree, 'Listener 2')
    assert.equal(textOf(find(first, hasClass('dsh-portal-badge'))), 'Listening')
    assert.equal(textOf(find(second, hasClass('dsh-portal-badge'))), 'Retrying')

    changeInput(inputByLabel(first, 'Address'), '127.0.0.2')
    await flush()
    first = fieldsetByLegend(panel.renderer.tree, 'Listener 1')
    second = fieldsetByLegend(panel.renderer.tree, 'Listener 2')
    assert.equal(textOf(find(first, hasClass('dsh-portal-badge'))), 'Pending')
    assert.equal(textOf(find(second, hasClass('dsh-portal-badge'))), 'Retrying')

    clickButton(panel.renderer.tree, 'Add listener')
    await flush()
    const added = fieldsetByLegend(panel.renderer.tree, 'Listener 3')
    assert.ok(added)
    assert.equal(textOf(find(added, hasClass('dsh-portal-badge'))), 'Pending')
    assert.equal(router.calls.configPosts.length, 0)
  } finally {
    panel.restore()
  }
})

test('treats a lost save response as saved when a re-read finds the saved listeners', async () => {
  const baselineListeners = [{ address: '127.0.0.1', port: 3088, allow: ['100.64.0.0/10'] }]
  const router = createScriptedFetch({
    config: { listeners: baselineListeners, canEdit: true },
    status: [{ address: '127.0.0.1', port: 3088, state: 'listening', lastError: null }],
  })
  router.state.post = (body) => {
    router.state.config = { listeners: body.listeners, canEdit: true }
    throw new TypeError('connection lost')
  }
  const panel = await mountPanel({ fetch: router.handler })
  try {
    await flush()
    clickButton(panel.renderer.tree, 'Edit listeners')
    await flush()
    const fieldset = fieldsetByLegend(panel.renderer.tree, 'Listener 1')
    changeInput(inputByLabel(fieldset, 'Rule 1'), '100.64.0.0/8')
    await flush()
    clickButton(panel.renderer.tree, 'Save')
    await flush()
    assert.equal(router.calls.configPosts.length, 1)
    assert.equal(router.calls.configGets.length, 2)
    assert.equal(
      find(panel.renderer.tree, (element) => element.props.role === 'alert'),
      null,
    )
    assert.ok(textOf(panel.renderer.tree).includes('The Portal is restarting'))
    assert.equal(panel.plugin.statusStore.view().restarting, true)
    assert.equal(buttonByText(panel.renderer.tree, 'Save').props.disabled, true)
    assert.equal(
      inputByLabel(fieldsetByLegend(panel.renderer.tree, 'Listener 1'), 'Rule 1').props.value,
      '100.64.0.0/8',
    )

    panel.timers.intervals[0].callback()
    await flush()
  } finally {
    panel.restore()
  }
})

test('reports an unconfirmed outcome and keeps the draft when a lost response cannot be verified', async () => {
  const router = createScriptedFetch({
    config: {
      listeners: [{ address: '127.0.0.1', port: 3088, allow: ['100.64.0.0/10'] }],
      canEdit: true,
    },
    status: [{ address: '127.0.0.1', port: 3088, state: 'listening', lastError: null }],
  })
  router.state.post = () => {
    throw new TypeError('connection lost')
  }
  const panel = await mountPanel({ fetch: router.handler })
  try {
    await flush()
    clickButton(panel.renderer.tree, 'Edit listeners')
    await flush()
    const fieldset = fieldsetByLegend(panel.renderer.tree, 'Listener 1')
    changeInput(inputByLabel(fieldset, 'Rule 1'), '100.64.0.0/8')
    await flush()
    clickButton(panel.renderer.tree, 'Save')
    await flush()
    assert.equal(router.calls.configPosts.length, 1)
    assert.equal(router.calls.configGets.length, 2)
    const alert = find(panel.renderer.tree, (element) => element.props.role === 'alert')
    assert.ok(alert)
    assert.ok(textOf(alert).includes('save outcome could not be confirmed'))
    assert.ok(textOf(alert).includes('Reload to check the current configuration'))
    assert.equal(
      inputByLabel(fieldsetByLegend(panel.renderer.tree, 'Listener 1'), 'Rule 1').props.value,
      '100.64.0.0/8',
    )
    assert.equal(panel.plugin.statusStore.view().restarting, false)
    assert.equal(buttonByText(panel.renderer.tree, 'Save').props.disabled, false)
  } finally {
    panel.restore()
  }
})

test('re-reads the configuration after a malformed server error instead of claiming failure', async () => {
  const router = createScriptedFetch({
    config: {
      listeners: [{ address: '127.0.0.1', port: 3088, allow: ['100.64.0.0/10'] }],
      canEdit: true,
    },
    status: [{ address: '127.0.0.1', port: 3088, state: 'listening', lastError: null }],
  })
  router.state.post = () => jsonHttpResponse({ error: 'not an error envelope' }, 400)
  const panel = await mountPanel({ fetch: router.handler })
  try {
    await flush()
    clickButton(panel.renderer.tree, 'Edit listeners')
    await flush()
    const fieldset = fieldsetByLegend(panel.renderer.tree, 'Listener 1')
    changeInput(inputByLabel(fieldset, 'Rule 1'), '100.64.0.0/8')
    await flush()
    clickButton(panel.renderer.tree, 'Save')
    await flush()
    assert.equal(router.calls.configPosts.length, 1)
    assert.equal(router.calls.configGets.length, 2)
    const alert = find(panel.renderer.tree, (element) => element.props.role === 'alert')
    assert.ok(alert)
    assert.ok(textOf(alert).includes('save outcome could not be confirmed'))
    assert.equal(
      inputByLabel(fieldsetByLegend(panel.renderer.tree, 'Listener 1'), 'Rule 1').props.value,
      '100.64.0.0/8',
    )
  } finally {
    panel.restore()
  }
})

test('does not trust a save response with a wrong media type and confirms by re-reading', async () => {
  const router = createScriptedFetch({
    config: {
      listeners: [{ address: '127.0.0.1', port: 3088, allow: ['100.64.0.0/10'] }],
      canEdit: true,
    },
    status: [{ address: '127.0.0.1', port: 3088, state: 'listening', lastError: null }],
  })
  router.state.post = (body) => {
    router.state.config = { listeners: body.listeners, canEdit: true }
    return jsonHttpResponse({ saved: true, listeners: body.listeners }, 200, 'text/html')
  }
  const panel = await mountPanel({ fetch: router.handler })
  try {
    await flush()
    clickButton(panel.renderer.tree, 'Edit listeners')
    await flush()
    const fieldset = fieldsetByLegend(panel.renderer.tree, 'Listener 1')
    changeInput(inputByLabel(fieldset, 'Rule 1'), '100.64.0.0/8')
    await flush()
    clickButton(panel.renderer.tree, 'Save')
    await flush()
    assert.equal(router.calls.configPosts.length, 1)
    assert.equal(router.calls.configGets.length, 2)
    assert.equal(
      find(panel.renderer.tree, (element) => element.props.role === 'alert'),
      null,
    )
    assert.ok(textOf(panel.renderer.tree).includes('The Portal is restarting'))
    assert.equal(panel.plugin.statusStore.view().restarting, true)

    panel.timers.intervals[0].callback()
    await flush()
  } finally {
    panel.restore()
  }
})

test('does not send a second save while one request is in flight', async () => {
  const gate = createGate()
  const router = createScriptedFetch({
    config: {
      listeners: [{ address: '127.0.0.1', port: 3088, allow: ['100.64.0.0/10'] }],
      canEdit: true,
    },
    status: [{ address: '127.0.0.1', port: 3088, state: 'listening', lastError: null }],
  })
  router.state.post = () => gate.promise
  const panel = await mountPanel({ fetch: router.handler })
  try {
    await flush()
    clickButton(panel.renderer.tree, 'Edit listeners')
    await flush()
    const fieldset = fieldsetByLegend(panel.renderer.tree, 'Listener 1')
    changeInput(inputByLabel(fieldset, 'Rule 1'), '100.64.0.0/8')
    await flush()
    const save = buttonByText(panel.renderer.tree, 'Save')
    save.props.onClick()
    save.props.onClick()
    await flush()
    assert.equal(router.calls.configPosts.length, 1)
    assert.equal(buttonByText(panel.renderer.tree, 'Saving').props.disabled, true)
    gate.resolve(
      jsonHttpResponse({ error: { code: 'conflict', message: 'The configuration changed.' } }, 409),
    )
    await flush()
    assert.equal(router.calls.configPosts.length, 1)
    assert.ok(find(panel.renderer.tree, (element) => element.props.role === 'alert'))
    assert.equal(buttonByText(panel.renderer.tree, 'Save').props.disabled, false)
  } finally {
    panel.restore()
  }
})

test('enters the shared restarting state after a save and recovers when the listeners report again', async () => {
  const baselineListeners = [{ address: '127.0.0.1', port: 3088, allow: ['100.64.0.0/10'] }]
  const router = createScriptedFetch({
    config: { listeners: baselineListeners, canEdit: true },
    status: [{ address: '127.0.0.1', port: 3088, state: 'listening', lastError: null }],
    post: (body) => {
      router.state.config = { listeners: body.listeners, canEdit: true }
      return jsonHttpResponse({ saved: true, listeners: body.listeners })
    },
  })
  const harness = await createMountedPlugin({ fetch: router.handler })
  try {
    harness.renderer.mount(harness.section.component)
    harness.renderer.mount(harness.indicator.component)
    await flush()
    clickButton(harness.renderer.trees[0], 'Edit listeners')
    await flush()
    const fieldset = fieldsetByLegend(harness.renderer.trees[0], 'Listener 1')
    changeInput(inputByLabel(fieldset, 'Rule 1'), '100.64.0.0/8')
    await flush()
    clickButton(harness.renderer.trees[0], 'Save')
    await flush()
    assert.ok(textOf(harness.renderer.trees[0]).includes('The Portal is restarting'))
    assert.equal(harness.plugin.statusStore.view().restarting, true)
    assertIndicator(harness.renderer.trees[1], {
      state: 'restarting',
      tone: 'warn',
      label: 'Portal restarting',
    })

    const poll = harness.timers.timeouts.find((handle) => !handle.cleared && handle.delay === 1500)
    assert.ok(poll, 'the form should schedule a bounded recovery poll')
    poll.callback()
    await flush(12)
    assertIndicator(harness.renderer.trees[1], {
      state: 'active',
      tone: 'success',
      label: 'Portal active',
    })
    assert.ok(
      textOf(harness.renderer.trees[0]).includes(
        'The Portal has restarted and the listeners are reporting again.',
      ),
    )
    assert.equal(harness.plugin.statusStore.view().restarting, false)
  } finally {
    harness.restore()
  }
})

test('reports a restart conflict and reloads the newer configuration without saving again', async () => {
  const baselineListeners = [{ address: '127.0.0.1', port: 3088, allow: ['100.64.0.0/10'] }]
  const newerListeners = [
    { address: '127.0.0.1', port: 3088, allow: ['100.64.0.0/8'] },
    { address: '100.64.0.7', port: 5000 },
  ]
  const router = createScriptedFetch({
    config: { listeners: baselineListeners, canEdit: true },
    status: [
      { address: '127.0.0.1', port: 3088, state: 'listening', lastError: null },
      { address: '100.64.0.7', port: 5000, state: 'listening', lastError: null },
    ],
    post: (body) => {
      router.state.config = { listeners: newerListeners, canEdit: true }
      return jsonHttpResponse({ saved: true, listeners: body.listeners })
    },
  })
  const panel = await mountPanel({ fetch: router.handler })
  try {
    await flush()
    clickButton(panel.renderer.tree, 'Edit listeners')
    await flush()
    const fieldset = fieldsetByLegend(panel.renderer.tree, 'Listener 1')
    changeInput(inputByLabel(fieldset, 'Rule 1'), '100.64.0.0/8')
    await flush()
    clickButton(panel.renderer.tree, 'Save')
    await flush()
    assert.equal(router.calls.configPosts.length, 1)
    assert.equal(router.calls.configGets.length, 1)
    assert.equal(panel.plugin.statusStore.view().restarting, true)

    const poll = panel.timers.timeouts.find((handle) => !handle.cleared && handle.delay === 1500)
    assert.ok(poll, 'the form should schedule a recovery poll')
    poll.callback()
    await flush(12)

    assert.equal(router.calls.configGets.length, 2)
    assert.equal(router.calls.configPosts.length, 1)
    const alert = find(panel.renderer.tree, (element) => element.props.role === 'alert')
    assert.ok(alert, 'the restart conflict should render an alert')
    assert.ok(
      textOf(alert).includes(
        'The listener configuration changed while the Portal was restarting. Reload to see the current configuration.',
      ),
    )
    assert.equal(buttonByText(panel.renderer.tree, 'Save').props.disabled, true)
    assert.equal(
      textOf(panel.renderer.tree).includes('Changes saved. The Portal is restarting'),
      false,
    )
    const deadline = panel.timers.timeouts.find((handle) => handle.delay === 30000)
    assert.ok(deadline, 'the form should have scheduled a restart deadline')
    assert.equal(deadline.cleared, true, 'the restart conflict should stop the recovery deadline')
    assert.deepEqual(router.state.config.listeners, newerListeners)

    clickButton(panel.renderer.tree, 'Reload')
    await flush(12)
    assert.equal(router.calls.configGets.length, 3)
    assert.equal(router.calls.configPosts.length, 1)
    assert.deepEqual(router.state.config.listeners, newerListeners)
    assert.equal(
      find(panel.renderer.tree, (element) => element.props.role === 'alert'),
      null,
    )
    const newer = fieldsetByLegend(panel.renderer.tree, 'Listener 2')
    assert.ok(newer, 'Reload should show the newer configuration')
    assert.equal(inputByLabel(newer, 'Address').props.value, '100.64.0.7')
    assert.equal(
      inputByLabel(fieldsetByLegend(panel.renderer.tree, 'Listener 1'), 'Rule 1').props.value,
      '100.64.0.0/8',
    )
    assert.equal(buttonByText(panel.renderer.tree, 'Save').props.disabled, true)
  } finally {
    panel.restore()
  }
})

test('reports a bounded restart timeout and points to the Host log', async () => {
  const router = createScriptedFetch({
    config: {
      listeners: [{ address: '127.0.0.1', port: 3088, allow: ['100.64.0.0/10'] }],
      canEdit: true,
    },
    status: [{ address: '127.0.0.1', port: 3088, state: 'listening', lastError: null }],
    post: (body) => jsonHttpResponse({ saved: true, listeners: body.listeners }),
  })
  const panel = await mountPanel({ fetch: router.handler })
  try {
    await flush()
    clickButton(panel.renderer.tree, 'Edit listeners')
    await flush()
    const fieldset = fieldsetByLegend(panel.renderer.tree, 'Listener 1')
    changeInput(inputByLabel(fieldset, 'Rule 1'), '100.64.0.0/8')
    await flush()
    clickButton(panel.renderer.tree, 'Save')
    await flush()
    const deadline = panel.timers.timeouts.find(
      (handle) => !handle.cleared && handle.delay === 30000,
    )
    assert.ok(deadline, 'the form should bound the restart wait')
    deadline.callback()
    await flush()
    assert.ok(
      textOf(panel.renderer.tree).includes(
        'The Portal has not reported back after the save. Check the Host log.',
      ),
    )
    assert.equal(panel.plugin.statusStore.view().restarting, true)

    panel.timers.intervals[0].callback()
    await flush()
    assert.equal(panel.plugin.statusStore.view().restarting, false)
  } finally {
    panel.restore()
  }
})

test('keeps the restarting state when a second save starts while a read is in flight', async () => {
  const listener = { address: '127.0.0.1', port: 3088, state: 'listening', lastError: null }
  let reads = 0
  const gates = []
  const harness = await mountIndicator({
    fetch: (_url, init) => {
      reads += 1
      if (reads === 1) return Promise.resolve(jsonResponse({ listeners: [listener] }))
      if (reads === 2) {
        const gate = createGate()
        gates.push({ gate, signal: init.signal })
        init.signal.addEventListener('abort', () => gate.reject(new Error('aborted')), {
          once: true,
        })
        return gate.promise
      }
      return Promise.resolve(jsonResponse({ listeners: [listener] }))
    },
  })
  try {
    await flush()
    harness.plugin.statusStore.markRestarting()
    await flush()
    harness.timers.intervals[0].callback()
    await flush()
    assert.equal(harness.calls.length, 2)
    harness.plugin.statusStore.markRestarting()
    assert.equal(gates[0].signal.aborted, true, 'the in-flight read should be aborted')
    await flush()
    assertIndicator(harness.renderer.tree, {
      state: 'restarting',
      tone: 'warn',
      label: 'Portal restarting',
    })

    harness.timers.intervals[0].callback()
    await flush()
    assertIndicator(harness.renderer.tree, {
      state: 'active',
      tone: 'success',
      label: 'Portal active',
    })
  } finally {
    harness.restore()
  }
})

test('adds every editor string to the English dictionary and renders the form through the injected translator', async () => {
  const definitions = await loadClient()
  const plugin = /** @type {{ apply: (ctx: object) => void }} */ (
    definitions[0].factory(() => ({ createElement }))
  )
  const fake = createFakeContext()
  plugin.apply(fake.ctx)
  const copy = fake.dictionaries[0].dict.en
  for (const key of [
    'editListeners',
    'editorTitle',
    'editorLoading',
    'editorMissing',
    'editorFailed',
    'editorUnavailableEditor',
    'editorUnavailableEntry',
    'editorUnavailableUnknown',
    'reload',
    'reloading',
    'close',
    'listenerHeading',
    'fieldAddress',
    'fieldAddressHint',
    'fieldPort',
    'allowHint',
    'addRule',
    'ruleLabel',
    'removeRule',
    'tlsToggle',
    'tlsHint',
    'tlsCertificate',
    'tlsKey',
    'addListener',
    'removeListener',
    'save',
    'saving',
    'cancel',
    'unsaved',
    'restartNote',
    'confirmHeading',
    'confirmSave',
    'destructiveRemoved',
    'destructiveRebound',
    'destructiveReboundTarget',
    'destructiveTls',
    'restartImpact',
    'pendingState',
    'fieldAddressRequired',
    'fieldPortInvalid',
    'fieldAllowRequired',
    'fieldCertRequired',
    'fieldKeyRequired',
    'clientErrorsSummary',
    'saveRejected',
    'fixErrorsNext',
    'overrideError',
    'overrideNext',
    'conflictError',
    'conflictNext',
    'activationError',
    'activationNext',
    'saveUnavailable',
    'saveUnavailableNext',
    'saveFailed',
    'saveFailedNext',
    'unconfirmedError',
    'unconfirmedNext',
    'reloadError',
    'reloadErrorNext',
    'restartingNotice',
    'restartRecovered',
    'restartTimeout',
    'restartConflict',
    'editorEmpty',
  ]) {
    assert.equal(typeof copy[key], 'string', `the en dictionary is missing "${key}"`)
    assert.ok(copy[key].length > 0, `the en dictionary entry "${key}" is empty`)
    assert.ok(!copy[key].includes('\u2014'), `the en dictionary entry "${key}" has an em dash`)
  }

  const t = (key) => `translated:${key}`
  const router = createScriptedFetch({
    config: { listeners: [{ address: '127.0.0.1', port: 3088 }], canEdit: true },
    status: [{ address: '127.0.0.1', port: 3088, state: 'listening', lastError: null }],
  })
  const panel = await mountPanel({ t, fetch: router.handler })
  try {
    await flush()
    clickButton(panel.renderer.tree, 'translated:editListeners')
    await flush()
    const fieldset = fieldsetByLegend(panel.renderer.tree, 'translated:listenerHeading 1')
    assert.ok(fieldset)
    assert.equal(inputByLabel(fieldset, 'translated:fieldAddress').props.value, '127.0.0.1')
    assert.ok(buttonByText(panel.renderer.tree, 'translated:addListener'))
    assert.ok(buttonByText(panel.renderer.tree, 'translated:save'))
    assert.ok(textOf(panel.renderer.tree).includes('translated:restartNote'))
  } finally {
    panel.restore()
  }
})

test('styles the listener editor with host theme tokens and never calls native confirm', () => {
  assert.doesNotMatch(source, /\bwindow\.confirm\b|\bconfirm\s*\(/)
  assert.doesNotMatch(source, /#[0-9a-fA-F]{3,8}\b/)
  assert.match(source, /\.dsh-portal-editor\s*\{[^}]*--dsw-alias-bg-layer-1/)
  assert.match(source, /\.dsh-portal-input\s*\{[^}]*--dsw-alias-border-l2/)
  assert.match(source, /\.dsh-portal-form-alert\s*\{[^}]*--dsw-alias-state-error-primary/)
  assert.match(source, /\.dsh-portal-confirm\s*\{[^}]*--dsw-alias-state-warn-primary/)
  assert.match(source, /@media \(max-width: 480px\) \{[\s\S]*?\.dsh-portal-field/)
  assert.match(source, /\.dsh-portal-field-label\s*\{[^}]*overflow-wrap: anywhere/)
  assert.match(source, /\.dsh-portal-field-error\s*\{[^}]*overflow-wrap: anywhere/)
  assert.match(source, /\.dsh-portal-input\s*\{[^}]*box-sizing: border-box/)
})

test('removing the last listener confirms inline, saves an empty list and shows the empty editor state', async () => {
  const baselineListeners = [{ address: '127.0.0.1', port: 3088, allow: ['100.64.0.0/10'] }]
  const router = createScriptedFetch({
    config: { listeners: baselineListeners, canEdit: true },
    status: [{ address: '127.0.0.1', port: 3088, state: 'listening', lastError: null }],
    post: (body) => {
      router.state.config = { listeners: body.listeners, canEdit: true }
      router.state.status = []
      return jsonHttpResponse({ saved: true, listeners: body.listeners })
    },
  })
  const panel = await mountPanel({ fetch: router.handler })
  try {
    await flush()
    clickButton(panel.renderer.tree, 'Edit listeners')
    await flush()
    clickButton(fieldsetByLegend(panel.renderer.tree, 'Listener 1'), 'Remove listener')
    await flush()
    assert.equal(fieldsetByLegend(panel.renderer.tree, 'Listener 1'), null)
    assert.ok(
      textOf(panel.renderer.tree).includes(
        'No listeners are configured. Add a listener to start the Portal.',
      ),
    )
    assert.equal(router.calls.configPosts.length, 0)

    clickButton(panel.renderer.tree, 'Save')
    await flush()
    const confirm = find(panel.renderer.tree, hasClass('dsh-portal-confirm'))
    assert.ok(confirm, 'removing the last listener should open the inline confirmation')
    assert.ok(textOf(confirm).includes('Removing listeners: 127.0.0.1:3088'))
    assert.ok(textOf(confirm).includes('Saving restarts the Portal.'))
    assert.equal(router.calls.configPosts.length, 0)
    clickButton(confirm, 'Save and restart')
    await flush()
    assert.equal(router.calls.configPosts.length, 1)
    assert.deepEqual(router.calls.configPosts[0].body, {
      listeners: [],
      base: baselineListeners,
    })
    assert.ok(
      textOf(panel.renderer.tree).includes(
        'No listeners are configured. Add a listener to start the Portal.',
      ),
    )
    assert.equal(buttonByText(panel.renderer.tree, 'Save').props.disabled, true)
    assert.ok(textOf(panel.renderer.tree).includes('The Portal is restarting'))

    panel.timers.intervals[0].callback()
    await flush()
  } finally {
    panel.restore()
  }
})

test('leaving edit mode or unmounting with an unsaved draft never saves and does not retain the draft', async () => {
  const router = createScriptedFetch({
    config: { listeners: [{ address: '127.0.0.1', port: 3088 }], canEdit: true },
    status: [{ address: '127.0.0.1', port: 3088, state: 'listening', lastError: null }],
  })
  const panel = await mountPanel({ fetch: router.handler })
  try {
    await flush()
    clickButton(panel.renderer.tree, 'Edit listeners')
    await flush()
    let fieldset = fieldsetByLegend(panel.renderer.tree, 'Listener 1')
    changeInput(inputByLabel(fieldset, 'Address'), '127.0.0.2')
    await flush()
    assert.ok(textOf(panel.renderer.tree).includes('Unsaved changes'))
    clickButton(panel.renderer.tree, 'Cancel')
    await flush()
    assert.equal(router.calls.configPosts.length, 0)
    clickButton(panel.renderer.tree, 'Edit listeners')
    await flush()
    fieldset = fieldsetByLegend(panel.renderer.tree, 'Listener 1')
    assert.equal(inputByLabel(fieldset, 'Address').props.value, '127.0.0.1')

    changeInput(inputByLabel(fieldset, 'Address'), '127.0.0.3')
    await flush()
    assert.ok(textOf(panel.renderer.tree).includes('Unsaved changes'))
    panel.renderer.unmount()
    await flush()
    assert.equal(router.calls.configPosts.length, 0)

    panel.renderer.mount(panel.section.component)
    await flush()
    clickButton(panel.renderer.tree, 'Edit listeners')
    await flush()
    fieldset = fieldsetByLegend(panel.renderer.tree, 'Listener 1')
    assert.equal(inputByLabel(fieldset, 'Address').props.value, '127.0.0.1')
    assert.equal(router.calls.configPosts.length, 0)
  } finally {
    panel.restore()
  }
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
