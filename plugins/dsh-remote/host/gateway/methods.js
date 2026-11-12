/**
 * Protocol method registry (docs/09 §5.1).
 *
 * The gateway resolves and dispatches; adding a capability means registering one
 * more usecase here from the composition root. A method entry is either unary
 * (`handler`) or stream-opening (`open`).
 *
 * @typedef {object} MethodDefinition
 * @property {string} action                       required role action (docs/03 §3.4)
 * @property {(params: any, context: {connection: object, signal: AbortSignal}) => Promise<unknown>} [handler]
 * @property {(params: any, context: {connection: object, send: (frame: object) => void, signal: AbortSignal}) => Promise<{dispose: () => void}|void>} [open]
 *
 * @typedef {object} MethodRegistry
 * @property {(name: string, definition: MethodDefinition) => void} register
 * @property {(name: string) => MethodDefinition|undefined} resolve
 * @property {() => string[]} names
 */

/**
 * @returns {MethodRegistry}
 */
export function createMethodRegistry() {
  /** @type {Map<string, MethodDefinition>} */
  const methods = new Map();
  return {
    register(name, definition) {
      if (typeof name !== 'string' || !name) throw new Error('dsh-remote: method name must be a non-empty string');
      if (!definition || typeof definition.action !== 'string') {
        throw new Error(`dsh-remote: method ${name} requires an action`);
      }
      if (!definition.handler && !definition.open) {
        throw new Error(`dsh-remote: method ${name} requires a handler or an open function`);
      }
      if (methods.has(name)) throw new Error(`dsh-remote: duplicate method ${name}`);
      methods.set(name, definition);
    },
    resolve(name) {
      return methods.get(name);
    },
    names: () => [...methods.keys()],
  };
}
