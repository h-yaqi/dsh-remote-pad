/**
 * Data-directory resolution for the plugin.
 *
 * Persisted state (devices, TLS material, audit) lives under
 * `$DSH_HOME/dsh-remote/`. The desktop launcher sets `DSH_HOME` to
 * `%USERPROFILE%\.dsh-desktop`; when the variable is absent (plain `dsh web`)
 * we fall back to the same directory so a plugin restart keeps its state.
 */

import os from 'node:os';
import path from 'node:path';

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string} absolute `$DSH_HOME`-equivalent root.
 */
export function resolveDshHome(env = process.env) {
  if (env.DSH_HOME && String(env.DSH_HOME).trim()) return path.resolve(String(env.DSH_HOME));
  return path.join(os.homedir(), '.dsh-desktop');
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string} absolute plugin data directory.
 */
export function resolveDataDir(env = process.env) {
  return path.join(resolveDshHome(env), 'dsh-remote');
}
