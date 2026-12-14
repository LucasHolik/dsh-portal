/**
 * Browser half of dsh-portal: a read-only status and allowlist panel for the
 * existing DSH Web GUI.
 *
 * This is a classic script, not an ES module. The shell evaluates it and the
 * module loader materialises the factory on first import. The factory requires
 * only `react` from the shell's module table, so the panel adds no dependency,
 * no iframe and no DOM outside its own component. The matching Host half is
 * `src/index.js`, which registers the token-free route this panel polls.
 */
window.__ModuleLoader__.load({
  id: '@lucasholik/dsh-portal',
  factory(require) {
    const React = require('react')

    /** Dictionary namespace owned by this plugin. */
    const NS = 'dsh-portal'
    /** Same-origin route registered by the Host half. */
    const STATUS_PATH = '/api/dsh-portal/status'
    /** Refresh cadence while the panel is mounted. */
    const POLL_INTERVAL_MS = 5_000
    /** How long one read may take before it is aborted and retried later. */
    const READ_TIMEOUT_MS = 10_000

    /** English copy for every visible string. */
    const en = {
      tab: 'Portal listeners',
      title: 'Portal listeners',
      intro: "Read-only view of this plugin's listeners and who may reach them.",
      refresh: 'Refresh',
      refreshing: 'Refreshing',
      loading: 'Loading listener status...',
      unavailable:
        "The Portal is not active, or no listener is configured. Check the profile's cordis.patch.yml and the Host log.",
      error: 'The listener status could not be loaded. Use Refresh to try again.',
      stale: 'Status could not be refreshed.',
      lastGood: 'Showing the last good reading from',
      updated: 'Updated',
      empty: 'No listeners are configured.',
      stateStarting: 'Starting',
      stateListening: 'Listening',
      stateRetrying: 'Retrying',
      stateFailed: 'Failed',
      stateClosed: 'Closed',
      stateUnknown: 'Unknown',
      lastErrorLabel: 'Last error',
      lastErrorHint: 'From the most recent failed attempt.',
      recoveredLabel: 'Recovered',
      recoveredHint: 'An earlier attempt failed; the listener is up now.',
      noError: 'No errors recorded.',
      allowedLabel: 'Allowed clients',
      allAddresses: 'All addresses',
      footer: "Listeners are edited in the profile's cordis.patch.yml, then the Host is reloaded.",
    }

    /** Map a supervisor state to its dictionary key. */
    const STATE_KEYS = {
      starting: 'stateStarting',
      listening: 'stateListening',
      retrying: 'stateRetrying',
      failed: 'stateFailed',
      closed: 'stateClosed',
    }

    /**
     * A successful snapshot is kept across failures so a blip never wipes the
     * last good reading.
     *
     * @typedef {object} PortalView
     * @property {'loading' | 'ready' | 'unavailable' | 'error'} status
     * @property {Record<string, unknown>[]} listeners
     * @property {number | null} updatedAt
     * @property {boolean} stale
     */

    /** Styles for the panel, rendered inside the component so unmount removes them. */
    const STYLE = `
      .dsh-portal-panel {
        display: flex;
        flex-direction: column;
        gap: 14px;
        width: 100%;
        max-width: 760px;
        color: var(--dsw-alias-label-primary);
      }
      .dsh-portal-header {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .dsh-portal-title {
        margin: 0;
        font-size: 16px;
        font-weight: 600;
        line-height: 24px;
      }
      .dsh-portal-refresh {
        border: 0.5px solid var(--dsw-alias-border-l2);
        border-radius: 8px;
        padding: 5px 12px;
        background: var(--dsw-alias-bg-base);
        color: var(--dsw-alias-label-primary);
        font: inherit;
        font-size: 13px;
        line-height: 20px;
        cursor: pointer;
      }
      .dsh-portal-refresh:active {
        background: var(--dsw-alias-interactive-bg-hover);
      }
      @media (hover: hover) {
        .dsh-portal-refresh:hover {
          background: var(--dsw-alias-interactive-bg-hover);
        }
      }
      .dsh-portal-refresh:focus-visible {
        outline: 2px solid var(--dsw-alias-state-business-primary);
        outline-offset: 2px;
      }
      .dsh-portal-refresh:disabled {
        cursor: default;
      }
      .dsh-portal-intro,
      .dsh-portal-message,
      .dsh-portal-footer {
        margin: 0;
        font-size: 13px;
        line-height: 20px;
        color: var(--dsw-alias-label-tertiary);
        overflow-wrap: anywhere;
      }
      .dsh-portal-message-error {
        color: var(--dsw-alias-state-error-primary);
      }
      .dsh-portal-live {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip: rect(0 0 0 0);
        clip-path: inset(50%);
        white-space: nowrap;
      }
      .dsh-portal-updated,
      .dsh-portal-stale {
        margin: 0;
        font-size: 12px;
        line-height: 18px;
        color: var(--dsw-alias-label-secondary);
        overflow-wrap: anywhere;
      }
      .dsh-portal-list {
        display: flex;
        flex-direction: column;
        gap: 10px;
        margin: 0;
        padding: 0;
        list-style: none;
      }
      .dsh-portal-listener {
        display: flex;
        flex-direction: column;
        gap: 10px;
        min-width: 0;
        border: 0.5px solid var(--dsw-alias-border-l2);
        border-radius: 12px;
        padding: 12px 14px;
        background: var(--dsw-alias-bg-layer-1);
      }
      .dsh-portal-listener-header {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
        min-width: 0;
      }
      .dsh-portal-target {
        font-size: 14px;
        font-weight: 600;
        line-height: 20px;
        overflow-wrap: anywhere;
      }
      .dsh-portal-badge {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        border: 0.5px solid var(--dsw-alias-border-l2);
        border-radius: 999px;
        padding: 1px 8px;
        background: var(--dsw-alias-bg-base);
        color: var(--dsw-alias-label-secondary);
        font-size: 12px;
        line-height: 18px;
        white-space: nowrap;
      }
      .dsh-portal-dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: var(--dsw-alias-label-tertiary);
        flex: 0 0 auto;
      }
      .dsh-portal-dot[data-state='listening'] {
        background: var(--dsw-alias-state-success-primary);
      }
      .dsh-portal-dot[data-state='starting'],
      .dsh-portal-dot[data-state='retrying'] {
        background: var(--dsw-alias-state-warn-primary);
      }
      .dsh-portal-dot[data-state='failed'] {
        background: var(--dsw-alias-state-error-primary);
      }
      .dsh-portal-details {
        display: grid;
        grid-template-columns: max-content minmax(0, 1fr);
        gap: 6px 12px;
        margin: 0;
      }
      .dsh-portal-label {
        color: var(--dsw-alias-label-secondary);
        font-size: 12px;
        line-height: 18px;
      }
      .dsh-portal-value {
        margin: 0;
        min-width: 0;
        font-size: 13px;
        line-height: 20px;
        overflow-wrap: anywhere;
      }
      .dsh-portal-error {
        display: flex;
        flex-direction: column;
        gap: 4px;
        min-width: 0;
      }
      .dsh-portal-error-code {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 12px;
        line-height: 18px;
        overflow-wrap: anywhere;
      }
      .dsh-portal-error-code[data-tone='error'] {
        color: var(--dsw-alias-state-error-primary);
      }
      .dsh-portal-error-code[data-tone='recovered'] {
        color: var(--dsw-alias-label-secondary);
      }
      .dsh-portal-error-message {
        margin: 0;
        overflow-wrap: anywhere;
      }
      .dsh-portal-hint {
        margin: 0;
        color: var(--dsw-alias-label-secondary);
        font-size: 12px;
        line-height: 18px;
      }
      .dsh-portal-no-error {
        margin: 0;
        color: var(--dsw-alias-label-secondary);
      }
      .dsh-portal-rules {
        display: flex;
        flex-direction: column;
        gap: 2px;
        margin: 0;
        padding: 0;
        list-style: none;
      }
      .dsh-portal-rule {
        overflow-wrap: anywhere;
      }
      .dsh-portal-footer {
        border-top: 0.5px solid var(--dsw-alias-border-l2);
        padding-top: 10px;
      }
      @media (max-width: 480px) {
        .dsh-portal-details {
          grid-template-columns: minmax(0, 1fr);
          gap: 2px;
        }
        .dsh-portal-value + .dsh-portal-label {
          margin-top: 6px;
        }
      }
    `

    /**
     * Use the slot's translator when it injects one, otherwise fall back to the
     * inline English dictionary so a missing `t` seat cannot blank the panel.
     *
     * @param {unknown} t
     * @returns {(key: string) => string}
     */
    function translator(t) {
      if (typeof t === 'function') return /** @type {(key: string) => string} */ (t)
      return (key) => en[key] ?? key
    }

    /**
     * Whether the page is hidden. Polling pauses then, so a background tab
     * does not keep reading the Host for ever.
     *
     * @returns {boolean}
     */
    function panelHidden() {
      return typeof document !== 'undefined' && document.visibilityState === 'hidden'
    }

    /**
     * Whether the panel root is rendered. The Settings section keeps a visited
     * tab mounted while another tab is shown, so the page stays visible while
     * the panel itself is `display: none` and has no client rects. A missing
     * ref or a runtime without `getClientRects` counts as visible, so the first
     * render and a browser-free test still poll.
     *
     * @param {Element | null | undefined} element
     * @returns {boolean}
     */
    function panelRendered(element) {
      if (element === null || element === undefined) return true
      if (typeof element.getClientRects !== 'function') return true
      return element.getClientRects().length > 0
    }

    /**
     * Format a timestamp as a local 24-hour time for the visible status lines.
     *
     * @param {number} timestamp
     * @returns {string}
     */
    function formatTime(timestamp) {
      const date = new Date(timestamp)
      try {
        return date.toLocaleTimeString(undefined, {
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        })
      } catch {
        const hours = String(date.getHours()).padStart(2, '0')
        const minutes = String(date.getMinutes()).padStart(2, '0')
        return `${hours}:${minutes}`
      }
    }

    /**
     * Format a listener target for display, bracketing an IPv6 literal.
     *
     * @param {{ address: string, port: number }} listener
     * @returns {string}
     */
    function formatTarget(listener) {
      const host = listener.address.includes(':') ? `[${listener.address}]` : listener.address
      return `${host}:${listener.port}`
    }

    /**
     * Render the last error of one listener as history, never as current state.
     * A listening listener that retains an error is shown as recovered, with
     * the secondary label colour instead of the red error treatment.
     *
     * @param {{ t: (key: string) => string, lastError: unknown, recovered: boolean, currentFailure: boolean }} props
     */
    function LastError({ t, lastError, recovered, currentFailure }) {
      if (lastError === null || typeof lastError !== 'object') {
        return React.createElement('p', { className: 'dsh-portal-no-error' }, t('noError'))
      }

      const error = /** @type {{ code?: unknown, message?: unknown }} */ (lastError)
      const code = typeof error.code === 'string' ? error.code : null
      const message = typeof error.message === 'string' ? error.message : ''

      return React.createElement(
        'div',
        { className: 'dsh-portal-error' },
        code === null
          ? null
          : React.createElement(
              'code',
              {
                className: 'dsh-portal-error-code',
                'data-tone': currentFailure ? 'error' : 'recovered',
              },
              code,
            ),
        React.createElement('p', { className: 'dsh-portal-error-message' }, message),
        React.createElement(
          'p',
          { className: 'dsh-portal-hint' },
          t(recovered ? 'recoveredHint' : 'lastErrorHint'),
        ),
      )
    }

    /**
     * Render the configured allowlist, or the allow-all wording when absent.
     *
     * @param {{ t: (key: string) => string, allow: unknown }} props
     */
    function AllowRules({ t, allow }) {
      if (!Array.isArray(allow)) {
        return React.createElement(
          'span',
          { className: 'dsh-portal-all-addresses' },
          t('allAddresses'),
        )
      }

      return React.createElement(
        'ul',
        { className: 'dsh-portal-rules' },
        allow.map((rule, index) =>
          React.createElement(
            'li',
            { key: `${index}:${String(rule)}`, className: 'dsh-portal-rule' },
            String(rule),
          ),
        ),
      )
    }

    /**
     * Render one listener: target, state badge, last error and allowlist.
     *
     * @param {{ t: (key: string) => string, listener: Record<string, unknown> }} props
     */
    function ListenerRow({ t, listener }) {
      const state = typeof listener.state === 'string' ? listener.state : 'unknown'
      const stateKey = STATE_KEYS[state] ?? 'stateUnknown'
      const lastError = listener.lastError === undefined ? null : listener.lastError
      const hasError = lastError !== null && typeof lastError === 'object'
      const recovered = state === 'listening' && hasError
      const currentFailure = state === 'retrying' || state === 'failed'
      const target = {
        address: typeof listener.address === 'string' ? listener.address : '',
        port: typeof listener.port === 'number' ? listener.port : 0,
      }

      return React.createElement(
        'li',
        { className: 'dsh-portal-listener' },
        React.createElement(
          'div',
          { className: 'dsh-portal-listener-header' },
          React.createElement('span', { className: 'dsh-portal-target' }, formatTarget(target)),
          React.createElement(
            'span',
            { className: 'dsh-portal-badge', 'data-state': state },
            React.createElement('span', {
              className: 'dsh-portal-dot',
              'data-state': state,
              'aria-hidden': true,
            }),
            t(stateKey),
          ),
        ),
        React.createElement(
          'dl',
          { className: 'dsh-portal-details' },
          React.createElement(
            'dt',
            { className: 'dsh-portal-label' },
            t(recovered ? 'recoveredLabel' : 'lastErrorLabel'),
          ),
          React.createElement(
            'dd',
            { className: 'dsh-portal-value' },
            React.createElement(LastError, {
              t,
              lastError,
              recovered,
              currentFailure,
            }),
          ),
          React.createElement('dt', { className: 'dsh-portal-label' }, t('allowedLabel')),
          React.createElement(
            'dd',
            { className: 'dsh-portal-value' },
            React.createElement(AllowRules, { t, allow: listener.allow }),
          ),
        ),
      )
    }

    /**
     * The read-only panel. It fetches the Host route on mount, polls it every
     * five seconds while the page is visible and the panel is rendered, and
     * aborts both on unmount. One fresh AbortController bounds every read, so a
     * hung request cannot block later refreshes. Refresh starts a read at once
     * unless one is in flight.
     *
     * @param {{ t?: unknown }} [props]
     */
    function PortalPanel(props) {
      const t = translator(props?.t)
      const rootRef = React.useRef(null)
      const [view, setView] = React.useState(
        /** @type {PortalView} */ ({
          status: 'loading',
          listeners: [],
          updatedAt: null,
          stale: false,
        }),
      )
      const [pending, setPending] = React.useState(false)
      const loadRef = React.useRef(() => {})
      const snapshotRef = React.useRef(
        /** @type {{ listeners: Record<string, unknown>[], updatedAt: number } | null} */ (null),
      )

      React.useEffect(() => {
        let mounted = true
        let inFlight = false
        /** @type {AbortController | null} */
        let controller = null

        /**
         * Keep the last good snapshot and report a transient read failure
         * without pretending the last reading is current.
         *
         * @param {'missing' | 'error'} kind
         */
        function applyFailure(kind) {
          const snapshot = snapshotRef.current
          if (snapshot !== null) {
            setView((current) =>
              current.status === 'ready' && current.stale
                ? current
                : {
                    status: 'ready',
                    listeners: snapshot.listeners,
                    updatedAt: snapshot.updatedAt,
                    stale: true,
                  },
            )
            return
          }

          const status = kind === 'missing' ? 'unavailable' : 'error'
          setView((current) =>
            current.status === status
              ? current
              : { status, listeners: [], updatedAt: null, stale: false },
          )
        }

        /** Fetch one snapshot and fold the outcome into the view state. */
        async function load() {
          if (inFlight) return
          inFlight = true
          setPending(true)

          const current = new AbortController()
          controller = current
          const timeout = setTimeout(() => {
            current.abort()
          }, READ_TIMEOUT_MS)

          try {
            /** @type {Response} */
            let response
            try {
              response = await fetch(STATUS_PATH, {
                cache: 'no-store',
                headers: { accept: 'application/json' },
                signal: current.signal,
              })
            } catch {
              if (mounted) applyFailure('error')
              return
            }

            if (!mounted) return
            if (current.signal.aborted) {
              applyFailure('error')
              return
            }

            if (response.status === 404) {
              applyFailure('missing')
              return
            }
            if (!response.ok) {
              applyFailure('error')
              return
            }

            /** @type {unknown} */
            let payload
            try {
              payload = await response.json()
            } catch {
              if (mounted) applyFailure('error')
              return
            }

            if (!mounted) return
            if (current.signal.aborted) {
              applyFailure('error')
              return
            }
            if (
              payload === null ||
              typeof payload !== 'object' ||
              !Array.isArray(/** @type {{ listeners?: unknown }} */ (payload).listeners)
            ) {
              applyFailure('error')
              return
            }

            const listeners = /** @type {{ listeners: Record<string, unknown>[] }} */ (payload)
              .listeners
            const updatedAt = Date.now()
            snapshotRef.current = { listeners, updatedAt }
            setView({ status: 'ready', listeners, updatedAt, stale: false })
          } finally {
            clearTimeout(timeout)
            if (controller === current) controller = null
            inFlight = false
            if (mounted) setPending(false)
          }
        }

        loadRef.current = load
        void load()
        const timer = setInterval(() => {
          if (panelHidden() || !panelRendered(rootRef.current)) return
          void load()
        }, POLL_INTERVAL_MS)

        return () => {
          mounted = false
          clearInterval(timer)
          controller?.abort()
        }
      }, [])

      /** Read the current status immediately unless a read is already running. */
      function refresh() {
        void loadRef.current()
      }

      let liveMessage = ''
      if (view.status === 'loading') {
        liveMessage = t('loading')
      } else if (view.status === 'unavailable') {
        liveMessage = t('unavailable')
      } else if (view.status === 'error') {
        liveMessage = t('error')
      }

      /** @type {unknown[]} */
      const body = []
      if (view.status === 'loading') {
        body.push(
          React.createElement(
            'p',
            { key: 'loading', className: 'dsh-portal-message' },
            t('loading'),
          ),
        )
      } else if (view.status === 'unavailable') {
        body.push(
          React.createElement(
            'p',
            { key: 'unavailable', className: 'dsh-portal-message' },
            t('unavailable'),
          ),
        )
      } else if (view.status === 'error') {
        body.push(
          React.createElement(
            'p',
            { key: 'error', className: 'dsh-portal-message dsh-portal-message-error' },
            t('error'),
          ),
        )
      } else {
        if (view.updatedAt !== null) {
          body.push(
            React.createElement(
              'p',
              { key: 'updated', className: 'dsh-portal-updated' },
              `${t('updated')} ${formatTime(view.updatedAt)}`,
            ),
          )
        }
        if (view.stale && view.updatedAt !== null) {
          body.push(
            React.createElement(
              'p',
              { key: 'stale', className: 'dsh-portal-stale' },
              `${t('stale')} ${t('lastGood')} ${formatTime(view.updatedAt)}.`,
            ),
          )
        }
        if (view.listeners.length === 0) {
          body.push(
            React.createElement('p', { key: 'empty', className: 'dsh-portal-message' }, t('empty')),
          )
        } else {
          body.push(
            React.createElement(
              'ul',
              { key: 'list', className: 'dsh-portal-list' },
              view.listeners.map((listener, index) =>
                React.createElement(ListenerRow, {
                  key: `${String(listener.address)}:${String(listener.port)}:${index}`,
                  t,
                  listener,
                }),
              ),
            ),
          )
        }
      }

      return React.createElement(
        'section',
        {
          ref: rootRef,
          className: 'dsh-portal-panel',
          'aria-busy': pending ? 'true' : 'false',
        },
        React.createElement('style', null, STYLE),
        React.createElement(
          'div',
          { className: 'dsh-portal-header' },
          React.createElement('h2', { className: 'dsh-portal-title' }, t('title')),
          React.createElement(
            'button',
            {
              type: 'button',
              className: 'dsh-portal-refresh',
              onClick: refresh,
              disabled: pending,
              'aria-busy': pending ? 'true' : 'false',
            },
            t(pending ? 'refreshing' : 'refresh'),
          ),
        ),
        React.createElement('p', { className: 'dsh-portal-intro' }, t('intro')),
        React.createElement('p', { className: 'dsh-portal-live', role: 'status' }, liveMessage),
        body,
        React.createElement('p', { className: 'dsh-portal-footer' }, t('footer')),
      )
    }

    /**
     * Register the settings page and the read-only status panel. The panel reads
     * the Host route with an ordinary same-origin fetch; there is no push
     * channel. The section owner's `close` and standard props are ignored, so
     * the panel renders with no props.
     *
     * @param {object} ctx Cordis client context.
     */
    function apply(ctx) {
      const t = ctx.locale.bind(NS)
      ctx.effect(() => ctx.locale.register(NS, { en }), 'dsh-portal: locale')

      ctx.slots.inject('settings.section', () =>
        ctx.slots.register(
          {
            name: 'settings.section',
            id: 'portal',
            order: 30,
            label: () => t('tab'),
          },
          PortalPanel,
        ),
      )
    }

    return { inject: ['slots', 'locale'], apply }
  },
})
