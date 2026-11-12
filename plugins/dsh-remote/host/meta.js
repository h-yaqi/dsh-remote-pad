/**
 * Static package facts shared by the Host and Client halves.
 */

/** Plugin version; keep in sync with package.json. */
export const PLUGIN_VERSION = '0.1.0';

/** DSH build this plugin was verified against (package.json `dsh.testedDshVersion`). */
export const TESTED_DSH_VERSION = '0.2.1-rc.2';

/** Protocol major version spoken by the `/v1` gateway. */
export const PROTO = 1;

/** Capabilities advertised in the `ready` frame. */
export const CAPS = [
  'session.stream',
  'session.create',
  'page',
  'approval.answer',
  'question.answer',
];
