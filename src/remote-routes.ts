/*
 * remote-routes.ts — the HTTP face of the browser bridge.
 *
 * The client half cannot import this package, so it posts one JSON object and reads one
 * JSON envelope back. Three rules keep the route honest:
 *
 *   1. POST only. A route that also answered GET would let a stray navigation create a
 *      workspace; 405 names the refusal instead.
 *   2. The body is bounded. A picker sends a host and a path, so 64 KiB is generous; a
 *      larger body is refused before any dependency is asked anything.
 *   3. A caller that leaves is a cancel, not a timeout: the request's own close event
 *      aborts the in-flight browse instead of letting it finish into a dead socket.
 *
 * HTTP status names transport facts (405/413/400/500); the envelope keeps semantic ones.
 * Both are rendered; neither is thrown at the browser.
 */
import { Buffer } from 'node:buffer'
import { handleRemoteApi, type RemoteApiDeps, type RemoteReply } from './remote-api.ts'

/** Where the client half posts. One prefix covers every op. */
export const ROUTE_PATH = '/api/remote-workspace'

/** The largest body a picker call can legitimately need. */
export const MAX_BODY_BYTES = 64 * 1024

export type WebRouteKind = 'exact' | 'prefix'

/** Request fields this module actually reads; a real IncomingMessage satisfies it. */
export interface RequestLike {
  readonly method?: string
  readonly on?: (event: string, listener: (...args: unknown[]) => void) => unknown
}

/** Response fields this module writes; a real ServerResponse satisfies it. */
export interface ResponseLike {
  statusCode?: number
  readonly writableEnded?: boolean
  /** Only used to hear the caller leave: `close` before the response ended is a cancel. */
  readonly on?: (event: string, listener: () => void) => unknown
  setHeader?: (name: string, value: string) => unknown
  end?: (body?: string) => unknown
}

export interface WebRoute {
  readonly kind: WebRouteKind
  readonly path: string
  readonly handler: (req: RequestLike, res: ResponseLike, peer?: unknown) => void | Promise<void>
  readonly auth?: unknown
}

/** The one service method the route registration needs. */
export interface WebServerLike {
  readonly register?: (route: WebRoute) => unknown
}

/** What a successful registration hands back: one disposer, no global state. */
export interface RouteHandle {
  dispose: () => void
}

export interface RouteOptions {
  readonly path?: string
  readonly maxBodyBytes?: number
}

/** One read of the request body, already classified. */
type BodyRead =
  | { kind: 'ok'; text: string }
  | { kind: 'too-large' }
  | { kind: 'aborted' }

/**
 * Register the bridge on the Host's own web server.
 * @param webServer - the host service; absent on a Host without one.
 * @param deps - the facts each op needs.
 * @param options - path and body cap, injected by tests.
 * @returns a handle whose dispose unregisters, or null when the Host has no route seat.
 */
export function registerRemoteRoutes(
  webServer: WebServerLike | null | undefined,
  deps: RemoteApiDeps,
  options: RouteOptions = {},
): RouteHandle | null {
  if (typeof webServer?.register !== 'function') return null
  const path = options.path ?? ROUTE_PATH
  const maxBodyBytes = options.maxBodyBytes ?? MAX_BODY_BYTES
  const handler = async (req: RequestLike, res: ResponseLike): Promise<void> => {
    await answer(req, res, deps, maxBodyBytes)
  }
  const registered = webServer.register({ kind: 'prefix', path, handler })
  return {
    dispose(): void {
      if (typeof registered !== 'function') return
      try {
        ;(registered as () => void)()
      } catch {
        // Already unregistered: dispose is idempotent from the caller's point of view.
      }
    },
  }
}

async function answer(req: RequestLike, res: ResponseLike, deps: RemoteApiDeps, maxBodyBytes: number): Promise<void> {
  const method = (req.method ?? 'POST').toUpperCase()
  if (method !== 'POST') {
    write(res, 405, { ok: false, op: '', code: 'method', message: 'this route answers POST only' })
    return
  }
  // The caller's cancel arrives on the same object the body does; one controller carries it.
  const controller = new AbortController()
  let settled = false
  const onGone = (): void => {
    if (!settled && res.writableEnded !== true) controller.abort()
  }
  req.on?.('aborted', onGone)
  // `req` 'close' fires as soon as the body has been consumed, which is NOT a cancel;
  // the caller leaving is the RESPONSE closing before it had ended. Listening on the
  // request there aborted every browse before it started (findings 17).
  res.on?.('close', onGone)
  const body = await readBody(req, maxBodyBytes)
  if (body.kind === 'too-large') {
    settled = true
    write(res, 413, { ok: false, op: '', code: 'too-large', message: `the body must stay under ${maxBodyBytes} bytes` })
    return
  }
  if (body.kind === 'aborted') {
    settled = true
    return
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(body.text)
  } catch {
    settled = true
    write(res, 400, { ok: false, op: '', code: 'bad-json', message: 'the body is not JSON' })
    return
  }
  let reply: RemoteReply
  try {
    reply = await handleRemoteApi(parsed, {
      hosts: deps.hosts,
      browse: (request) => deps.browse({ ...request, signal: controller.signal }),
      ...(deps.create === undefined ? {} : { create: deps.create }),
      ...(deps.bindings === undefined ? {} : { bindings: deps.bindings }),
      // read/write carry the same cancel as browse: a page that leaves stops the call.
      ...(deps.read === undefined ? {} : { read: (request) => deps.read!({ ...request, signal: controller.signal }) }),
      ...(deps.write === undefined ? {} : { write: (request) => deps.write!({ ...request, signal: controller.signal }) }),
      ...(deps.search === undefined ? {} : { search: (request) => deps.search!({ ...request, signal: controller.signal }) }),
      ...(deps.gitStatus === undefined ? {} : { gitStatus: (request) => deps.gitStatus!({ ...request, signal: controller.signal }) }),
      ...(deps.gitDiff === undefined ? {} : { gitDiff: (request) => deps.gitDiff!({ ...request, signal: controller.signal }) }),
      // v0.2 R5 (B1): the plugin's own terminal channel. These are already session-
      // scoped calls (no per-request signal to re-bind); forwarded as-is, absence as-is.
      ...(deps.terminalOpen === undefined ? {} : { terminalOpen: deps.terminalOpen }),
      ...(deps.terminalPoll === undefined ? {} : { terminalPoll: deps.terminalPoll }),
      ...(deps.terminalInput === undefined ? {} : { terminalInput: deps.terminalInput }),
      ...(deps.terminalClose === undefined ? {} : { terminalClose: deps.terminalClose }),
    })
  } catch (error) {
    settled = true
    write(res, 500, {
      ok: false,
      op: '',
      code: 'internal',
      message: error instanceof Error ? error.message : String(error),
    })
    return
  }
  settled = true
  write(res, 200, reply)
}

/** Read a bounded body. A stream that ends mid-way is a cancel, never an empty object. */
function readBody(req: RequestLike, maxBytes: number): Promise<BodyRead> {
  if (typeof req.on !== 'function') return Promise.resolve({ kind: 'ok', text: '' })
  return new Promise((resolve) => {
    let size = 0
    let done = false
    const chunks: string[] = []
    const finish = (read: BodyRead): void => {
      if (done) return
      done = true
      resolve(read)
    }
    req.on?.('data', (chunk: unknown) => {
      if (done) return
      const text = typeof chunk === 'string' ? chunk : chunk instanceof Buffer ? chunk.toString('utf8') : String(chunk)
      size += Buffer.byteLength(text)
      if (size > maxBytes) {
        finish({ kind: 'too-large' })
        return
      }
      chunks.push(text)
    })
    req.on?.('end', () => finish({ kind: 'ok', text: chunks.join('') }))
    req.on?.('aborted', () => finish({ kind: 'aborted' }))
  })
}

/** Write one envelope; a response already ended by the caller is left alone. */
function write(res: ResponseLike, status: number, reply: RemoteReply): void {
  if (res.writableEnded === true) return
  res.setHeader?.('content-type', 'application/json; charset=utf-8')
  res.setHeader?.('cache-control', 'no-store')
  res.statusCode = status
  res.end?.(JSON.stringify(reply))
}
