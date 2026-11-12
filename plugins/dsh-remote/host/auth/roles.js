/**
 * Role -> action policy (docs/03 §3.4).
 *
 * Roles are cumulative single values: viewer ⊂ operator ⊂ approver ⊂ admin.
 */

/**
 * @typedef {'viewer'|'operator'|'approver'|'admin'} Role
 */

const VIEWER = Object.freeze(['session.read', 'workspace.read', 'blob.read']);

const OPERATOR = Object.freeze([
  ...VIEWER,
  'session.prompt',
  'session.cancel',
  'session.queue',
  'session.create',
  'session.model',
  'session.write',
  'question.answer',
  'blob.write',
]);

const APPROVER = Object.freeze([...OPERATOR, 'approval.read', 'approval.answer']);

const ADMIN = Object.freeze([
  ...APPROVER,
  'device.list',
  'device.revoke',
  'audit.read',
  'settings.write',
]);

/** @type {Readonly<Record<string, readonly string[]>>} */
export const ROLE_ACTIONS = Object.freeze({
  viewer: VIEWER,
  operator: OPERATOR,
  approver: APPROVER,
  admin: ADMIN,
});

export const ROLES = Object.freeze(Object.keys(ROLE_ACTIONS));

/** @type {Role} */
export const DEFAULT_ROLE = 'approver';

/**
 * @param {unknown} role
 * @returns {boolean}
 */
export function isRole(role) {
  return typeof role === 'string' && Object.hasOwn(ROLE_ACTIONS, role);
}

/**
 * @param {unknown} role
 * @returns {string[]}
 */
export function actionsOf(role) {
  return isRole(role) ? [...ROLE_ACTIONS[/** @type {string} */ (role)]] : [];
}

/**
 * @param {unknown} role
 * @param {string} action
 * @returns {boolean}
 */
export function can(role, action) {
  return actionsOf(role).includes(action);
}
