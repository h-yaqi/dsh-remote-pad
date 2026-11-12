/**
 * Usecase registration (the only place the composition root touches capabilities).
 */

import { registerSessionReadMethods } from './session-read.js';
import { registerSessionOpenMethod } from './session-open.js';
import { registerSessionWriteMethods } from './session-write.js';
import { registerMetaMethods } from './meta.js';

/**
 * @param {import('../gateway/methods.js').MethodRegistry} methods
 * @param {object} deps
 */
export function registerAllMethods(methods, deps) {
  registerSessionReadMethods(methods, deps);
  registerSessionOpenMethod(methods, deps);
  registerSessionWriteMethods(methods, deps);
  registerMetaMethods(methods, deps);
  return methods;
}
