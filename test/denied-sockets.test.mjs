import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { createDeniedSocketTracker } from '../src/denied-sockets.js'

/**
 * The narrow socket surface the tracker uses, recording how often disposal
 * reached `destroy()`. A real socket emits `close` from `destroy()`, so the
 * fake does the same and exercises removal-on-close without a timing window.
 */
class FakeSocket extends EventEmitter {
  constructor() {
    super()
    this.destroyed = false
    this.destroyCalls = 0
  }

  destroy() {
    this.destroyCalls += 1
    if (this.destroyed) return
    this.destroyed = true
    this.emit('close')
  }
}

test('destroys each tracked socket once and is idempotent', () => {
  const tracker = createDeniedSocketTracker()
  const first = new FakeSocket()
  const second = new FakeSocket()

  tracker.track(first)
  tracker.track(first)
  tracker.track(second)

  tracker.close()
  tracker.close()

  assert.equal(first.destroyCalls, 1)
  assert.equal(second.destroyCalls, 1)
})

test('forgets a socket that closed on its own', () => {
  const tracker = createDeniedSocketTracker()
  const socket = new FakeSocket()

  tracker.track(socket)
  socket.destroy()
  tracker.close()

  assert.equal(socket.destroyCalls, 1)
})

test('ignores a socket that is already destroyed', () => {
  const tracker = createDeniedSocketTracker()
  const socket = new FakeSocket()
  socket.destroy()

  tracker.track(socket)
  tracker.close()

  assert.equal(socket.destroyCalls, 1)
})

test('releases a socket tracked after close', () => {
  const tracker = createDeniedSocketTracker()
  tracker.close()

  const socket = new FakeSocket()
  tracker.track(socket)

  assert.equal(socket.destroyed, true)
  assert.equal(socket.destroyCalls, 1)
})

test('keeps releasing the remaining sockets when one destroy throws', () => {
  const tracker = createDeniedSocketTracker()
  const throwing = new FakeSocket()
  throwing.destroy = () => {
    throwing.destroyCalls += 1
    throw new Error('already gone')
  }
  const live = new FakeSocket()

  tracker.track(throwing)
  tracker.track(live)

  assert.doesNotThrow(() => tracker.close())
  assert.equal(live.destroyCalls, 1)
})
