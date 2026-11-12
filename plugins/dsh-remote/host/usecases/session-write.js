/**
 * Write usecases: `session.prompt`, `session.cancel` (docs/03 §5.3).
 *
 * `requestId` is the App-minted idempotency key; the gateway caches the result so
 * a retry after a dropped response returns the first acceptance, and DSH itself
 * deduplicates on the same key.
 */

import { rpcError } from '../errors.js';

const MAX_PROMPT_PARTS = 8;

/**
 * @param {import('../gateway/methods.js').MethodRegistry} methods
 * @param {object} deps
 * @param {ReturnType<typeof import('../adapters/session-api.js').createSessionApi>} deps.sessionApi
 */
export function registerSessionWriteMethods(methods, deps) {
  const { sessionApi } = deps;

  methods.register('session.prompt', {
    action: 'session.prompt',
    handler: async (params, context) => {
      if (!params || typeof params !== 'object') throw rpcError('INVALID_ARGUMENT', 'prompt params are required');
      const requestId = requireString(params.requestId, 'requestId');
      const sessionId = requireString(params.sessionId, 'sessionId');
      const mode = params.mode === 'steer' ? 'steer' : 'queue';
      if (!Array.isArray(params.content) || params.content.length === 0) {
        throw rpcError('INVALID_ARGUMENT', 'content must be a non-empty array');
      }
      if (params.content.length > MAX_PROMPT_PARTS) {
        throw rpcError('INVALID_ARGUMENT', `content supports at most ${MAX_PROMPT_PARTS} parts`);
      }
      const content = params.content.map(toDshContentPart);
      if (context?.signal?.aborted) throw rpcError('TIMEOUT', 'request aborted');
      await sessionApi.prompt(
        {
          requestId,
          sessionId,
          mode,
          content,
          ...(typeof params.clientTimeZone === 'string' ? { clientTimeZone: params.clientTimeZone } : {}),
        },
        context?.signal,
      );
      return { accepted: true };
    },
  });

  methods.register('session.cancel', {
    action: 'session.cancel',
    handler: async (params) => {
      const sessionId = requireString(params?.sessionId, 'sessionId');
      await sessionApi.cancel(sessionId);
      return { accepted: true };
    },
  });
}

/**
 * Map a protocol prompt part to a DSH `PromptContentPart`.
 * Blob uploads are outside the MVP; the App must send image bytes inline or text.
 * @param {any} part
 * @returns {object}
 */
function toDshContentPart(part) {
  if (!part || typeof part !== 'object') throw rpcError('INVALID_ARGUMENT', 'invalid content part');
  if (part.type === 'text') {
    if (typeof part.text !== 'string') throw rpcError('INVALID_ARGUMENT', 'text part requires a text string');
    return { type: 'text', text: part.text };
  }
  if (part.type === 'image') {
    if (typeof part.data !== 'string' || !part.data) {
      throw rpcError('INVALID_ARGUMENT', 'image part requires base64 data');
    }
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(part.mediaType)) {
      throw rpcError('INVALID_ARGUMENT', 'unsupported image mediaType');
    }
    return {
      type: 'image',
      mediaType: part.mediaType,
      data: part.data,
      ...(typeof part.name === 'string' ? { name: part.name } : {}),
    };
  }
  if (part.type === 'blob') {
    throw rpcError('INVALID_ARGUMENT', 'blob prompt parts are not enabled in this MVP; upload is a follow-up', {
      details: { reason: 'blob_unsupported' },
    });
  }
  throw rpcError('INVALID_ARGUMENT', `unsupported content part type ${String(part.type)}`);
}

/**
 * @param {unknown} value
 * @param {string} field
 * @returns {string}
 */
function requireString(value, field) {
  if (typeof value !== 'string' || !value) throw rpcError('INVALID_ARGUMENT', `${field} is required`);
  return value;
}
