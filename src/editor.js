import { isDeepStrictEqual } from 'node:util'
import { CompatibilityError, probeCompatibility } from './compat.js'
import { ConfigError, resolveConfig } from './config.js'
import { validateListeners } from './validate.js'

/**
 * A save failure with a stable code the route can turn into a safe response.
 */
export class EditorError extends Error {
  /**
   * @param {'unavailable' | 'invalid-config' | 'conflict' | 'overridden' | 'activation-failed'} code
   * @param {string} message Safe, human-readable message with no secret material.
   * @param {{ fields?: Record<string, string> }} [options] Field-keyed validation messages.
   */
  constructor(code, message, options = {}) {
    super(message)
    this.name = 'EditorError'
    this.code = code
    if (options.fields !== undefined) this.fields = options.fields
  }
}

/**
 * Create the adapter around the optional configuration editor. Every service is
 * looked up at call time so a missing editor or entry degrades to a read-only
 * result instead of failing activation. The adapter only calls
 * `configEditor.edit`; it never reads, filters or writes the profile patch.
 *
 * @param {object} options
 * @param {import('./index.js').PortalContext} options.ctx Host context.
 * @param {string | null} options.origin Host origin captured at activation, or
 *   null when activation skipped the compatibility probe for an empty config.
 * @param {import('./config.js').ListenerConfig[]} options.listeners Currently
 *   active, resolved listeners.
 * @returns {{
 *   read: () => { listeners: import('./config.js').ListenerConfig[], canEdit: boolean, reason?: string },
 *   save: (candidate: { listeners: unknown, base: unknown }) => Promise<{ listeners: import('./config.js').ListenerConfig[] }>,
 * }}
 */
export function createConfigurationEditor({ ctx, origin, listeners }) {
  const activeListeners = listeners

  return {
    read() {
      const availability = readAvailability(ctx)
      if (!availability.canEdit) {
        return {
          listeners: activeListeners,
          canEdit: false,
          reason: availability.reason,
        }
      }
      return { listeners: activeListeners, canEdit: true }
    },

    async save({ listeners: candidateRaw, base }) {
      const availability = readAvailability(ctx)
      if (!availability.canEdit) {
        throw new EditorError('unavailable', unavailableMessage(availability.reason))
      }
      const { editor, entry } = availability

      const candidate = resolveCandidate(candidateRaw)
      let rawCurrent
      try {
        rawCurrent = entry.options?.config
      } catch {
        throw new EditorError(
          'conflict',
          'The current listener configuration could not be read; reload and try again.',
        )
      }
      const current = resolveListeners(rawCurrent)
      if (current === null) {
        throw new EditorError(
          'conflict',
          'The current listener configuration could not be read; reload and try again.',
        )
      }
      if (!Array.isArray(base) || !isDeepStrictEqual(base, current)) {
        throw new EditorError(
          'conflict',
          'The listener configuration changed since it was loaded; reload and try again.',
        )
      }

      // A candidate identical to the running configuration needs no write and
      // must not restart the plugin (D-024).
      if (isDeepStrictEqual(candidate, current)) return { listeners: candidate }

      validateCandidate(ctx, origin, candidate)

      try {
        await editor.edit(entry, (raw) => {
          const latest = resolveListeners(raw)
          if (latest === null || !isDeepStrictEqual(base, latest)) {
            throw new EditorError(
              'conflict',
              'The listener configuration changed while the save was in progress; reload and try again.',
            )
          }
          const currentRaw = isPlainObject(raw) ? raw : {}
          return { ...currentRaw, listeners: candidate }
        })
      } catch (error) {
        if (error instanceof EditorError) throw error
        throw mapEditError(error)
      }

      return { listeners: candidate }
    },
  }
}

/**
 * Read the optional editor service and the running plugin entry. Any failure to
 * read them is reported as a read-only reason, never thrown.
 *
 * @param {import('./index.js').PortalContext} ctx
 * @returns {{ canEdit: true, editor: { edit: Function }, entry: object } | { canEdit: false, reason: string }}
 */
function readAvailability(ctx) {
  const editor = readEditor(ctx)
  if (editor === undefined) return { canEdit: false, reason: 'missing-editor' }

  const entry = readEntry(ctx)
  if (entry === undefined) return { canEdit: false, reason: 'missing-entry' }

  return { canEdit: true, editor, entry }
}

/**
 * @param {import('./index.js').PortalContext} ctx
 * @returns {{ edit: Function } | undefined}
 */
function readEditor(ctx) {
  if (typeof ctx?.get !== 'function') return undefined

  /** @type {unknown} */
  let editor
  try {
    editor = ctx.get('configEditor')
  } catch {
    return undefined
  }

  if (!isPlainObject(editor) || typeof editor.edit !== 'function') return undefined
  return /** @type {{ edit: Function }} */ (editor)
}

/**
 * @param {import('./index.js').PortalContext} ctx
 * @returns {object | undefined}
 */
function readEntry(ctx) {
  try {
    const entry = ctx?.fiber?.entry
    return isPlainObject(entry) ? entry : undefined
  } catch {
    return undefined
  }
}

/**
 * Validate the candidate with the shape validator, turning a field error into a
 * safe typed error.
 *
 * @param {unknown} candidateRaw
 * @returns {import('./config.js').ListenerConfig[]}
 */
function resolveCandidate(candidateRaw) {
  if (!Array.isArray(candidateRaw)) {
    throw new EditorError('invalid-config', 'listeners must be an array of listener objects', {
      fields: { listeners: 'listeners must be an array of listener objects' },
    })
  }

  try {
    return resolveConfig({ listeners: candidateRaw }).listeners
  } catch (error) {
    throw toInvalidConfig(error)
  }
}

/**
 * Read a complete raw configuration's resolved listeners, or null when the raw
 * value cannot be resolved. The editor only ever stores configurations this
 * plugin can resolve, so null marks a configuration changed out from under us.
 *
 * @param {unknown} raw
 * @returns {import('./config.js').ListenerConfig[] | null}
 */
function resolveListeners(raw) {
  try {
    return resolveConfig(raw).listeners
  } catch {
    return null
  }
}

/**
 * Run the activation checks on a changed candidate before the editor is called.
 * An empty configuration never probed the Host contract at activation, so the
 * first save performs that structural probe before anything can be written.
 *
 * @param {import('./index.js').PortalContext} ctx
 * @param {string | null} origin
 * @param {import('./config.js').ListenerConfig[]} candidate
 */
function validateCandidate(ctx, origin, candidate) {
  /** @type {string | null} */
  let candidateOrigin = origin
  try {
    if (candidateOrigin === null || candidateOrigin === undefined) {
      candidateOrigin = probeCompatibility(ctx).origin
    }
    validateListeners(candidate, candidateOrigin)
  } catch (error) {
    if (error instanceof CompatibilityError) {
      throw new EditorError(
        'activation-failed',
        'The Host does not provide the contract needed to activate listeners; nothing was saved.',
      )
    }
    if (error instanceof ConfigError) throw toInvalidConfig(error)
    throw new EditorError(
      'activation-failed',
      'The Host could not activate the listener configuration; nothing was saved.',
    )
  }
}

/**
 * @param {unknown} error
 * @returns {EditorError}
 */
function toInvalidConfig(error) {
  if (error instanceof ConfigError) {
    return new EditorError('invalid-config', error.message, {
      fields: { [error.field]: error.message },
    })
  }
  return new EditorError(
    'activation-failed',
    'The Host could not validate the listener configuration; nothing was saved.',
  )
}

/**
 * Map the editor's own refusals to stable, safe codes. Unknown failures are
 * activation failures; the raw error is never returned to the browser.
 *
 * @param {unknown} error
 * @returns {EditorError}
 */
function mapEditError(error) {
  const message = error instanceof Error ? error.message : String(error)

  if (/overrid/i.test(message)) {
    return new EditorError(
      'overridden',
      'The listener configuration is overridden by a home patch or command-line overlay; change it there instead.',
    )
  }
  if (
    /no longer available|changed during|no longer active|changed during the edit|home patch changed/i.test(
      message,
    )
  ) {
    return new EditorError(
      'conflict',
      'The listener configuration changed while the save was in progress; reload and try again.',
    )
  }
  return new EditorError(
    'activation-failed',
    'The Host could not activate the listener configuration; the previous configuration was kept.',
  )
}

/**
 * @param {string} reason
 * @returns {string}
 */
function unavailableMessage(reason) {
  if (reason === 'missing-entry') {
    return 'The running plugin entry is unavailable; listeners cannot be saved from this page.'
  }
  return 'The Host does not provide a configuration editor; listeners cannot be saved from this page.'
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
