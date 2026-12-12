/**
 * Keeps every socket a denial has answered until it closes, so disposal can
 * destroy any that a peer is holding half-open. The HTTP server stops tracking
 * a socket when it emits `upgrade`, so `server.closeAllConnections()` cannot
 * reach these.
 */

/**
 * The socket surface the tracker needs. Kept narrow so a unit test can use a
 * fake and the plugin keeps one disposal path.
 *
 * @typedef {object} TrackableSocket
 * @property {boolean} destroyed
 * @property {() => void} destroy
 * @property {(event: 'close', listener: () => void) => unknown} once
 */

/**
 * @typedef {object} DeniedSocketTracker
 * @property {(socket: TrackableSocket) => void} track Starts tracking a socket
 *   that has just been denied. A socket that is already destroyed is ignored;
 *   one tracked after `close()` is destroyed straight away.
 * @property {() => void} close Destroys every tracked socket and forgets it.
 *   Idempotent, and a socket that closed on its own is not destroyed again.
 */

/**
 * Build a tracker for the sockets a denial path has answered but not yet
 * released. `close()` is safe to call more than once and never throws, so a
 * plugin disposal cannot be stopped by one already-dead socket.
 *
 * @returns {DeniedSocketTracker}
 */
export function createDeniedSocketTracker() {
  /** @type {Set<TrackableSocket>} */
  const sockets = new Set()
  let closed = false

  return {
    track(socket) {
      if (socket.destroyed) return
      if (closed) {
        destroyQuietly(socket)
        return
      }

      sockets.add(socket)
      socket.once('close', () => sockets.delete(socket))
    },

    close() {
      closed = true
      const tracked = [...sockets]
      sockets.clear()
      for (const socket of tracked) destroyQuietly(socket)
    },
  }
}

/**
 * Destroy a socket without letting a disposal raise an error.
 *
 * @param {TrackableSocket} socket
 */
function destroyQuietly(socket) {
  try {
    socket.destroy()
  } catch {
    // The stream is already gone; there is nothing left to release.
  }
}
