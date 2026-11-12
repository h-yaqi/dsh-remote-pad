// @ts-check
/**
 * Port contracts for the Host half (docs/09 §4).
 *
 * Runtime-neutral: this module exports no values. Usecases depend only on the
 * shapes declared here, and the composition root (`index.js`) injects concrete
 * adapters that satisfy them.
 */

/**
 * @typedef {object} RemoteInvoker
 * @property {(namespace: string, method: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown>} invoke
 * @property {(namespace: string, method: string, args: Record<string, unknown>, signal?: AbortSignal) => AsyncIterable<unknown>} stream
 */

/**
 * @typedef {object} SessionReader
 * @property {(cursor?: string) => Promise<object[]>} list
 * @property {(sessionId: string) => Promise<object|null>} projections
 * @property {(request: {sessionId: string, throughSeq?: number, beforeSeq?: number, maxMessages?: number}) => Promise<{records: object[], hasMore: boolean, cursor?: number}>} page
 */

/**
 * @typedef {object} SessionWriter
 * @property {(request: object) => Promise<unknown>} prompt
 * @property {(sessionId: string) => Promise<unknown>} cancel
 */

/**
 * @typedef {object} SessionStreamer
 * @property {(request: {sessionId: string, maxMessages?: number, assistantStream?: true}, signal: AbortSignal) => AsyncIterable<object>} follow
 */

/**
 * @typedef {object} ApprovalSeam
 * @property {(handler: (req: object, next: () => Promise<string>) => Promise<string|undefined>) => () => void} start
 */

/**
 * @typedef {object} DeviceRegistry
 * @property {(record: object) => Promise<object>} add
 * @property {(id: string) => object|undefined} find
 * @property {(publicKey: string) => object|undefined} findByPublicKey
 * @property {() => object[]} list
 * @property {(id: string) => Promise<boolean>} revoke
 * @property {(id: string, patch: object) => Promise<void>} update
 */

/**
 * @typedef {object} EventSource
 * @property {(fn: (session: object, event: object) => void) => () => void} onSessionEvent
 * @property {(fn: (payload: object) => void) => () => void} onAssistantStream
 * @property {(fn: (payload: object) => void) => () => void} onAgentStatus
 * @property {(kind: string, fn: (...args: unknown[]) => void) => () => void} onApiSession
 * @property {() => void} dispose
 */

/**
 * @typedef {object} AuditSink
 * @property {(entry: object) => void} record
 * @property {() => object[]} recent
 */

export {};
