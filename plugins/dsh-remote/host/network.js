/**
 * Listen-address resolution and certificate SAN planning.
 *
 * Default `listenHost: "auto"` enumerates OS interfaces and prefers the primary
 * private LAN IPv4 (this workstation: 192.168.3.30). Loopback is the fallback so
 * the plugin still starts on a machine without a LAN address (adb reverse /
 * Tailscale scenarios).
 */

import os from 'node:os';

/**
 * @param {string} listenHost configured value: 'auto' | 'loopback' | IPv4 literal
 * @returns {{listenHost: string, primary: string, lanIps: string[], ips: string[], dns: string[], source: 'auto'|'loopback'|'literal'}}
 */
export function resolveNetwork(listenHost) {
  const lanIps = enumerateLanIpv4();
  const hostName = safeHostname();
  const dns = [...new Set(['localhost', hostName].filter(Boolean))];
  const allIps = [...new Set(['127.0.0.1', ...lanIps])];

  if (listenHost === 'loopback') {
    return { listenHost: '127.0.0.1', primary: '127.0.0.1', lanIps, ips: allIps, dns, source: 'loopback' };
  }
  if (listenHost && listenHost !== 'auto') {
    return { listenHost, primary: listenHost, lanIps, ips: [...new Set([listenHost, ...allIps])], dns, source: 'literal' };
  }
  const preferred = pickPreferred(lanIps);
  const primary = preferred ?? '127.0.0.1';
  return { listenHost: primary, primary, lanIps, ips: allIps, dns, source: 'auto' };
}

/**
 * @returns {string[]}
 */
export function enumerateLanIpv4() {
  /** @type {string[]} */
  const result = [];
  const interfaces = os.networkInterfaces();
  for (const [name, addresses] of Object.entries(interfaces)) {
    for (const address of addresses ?? []) {
      if (address.family !== 'IPv4' && address.family !== 4) continue;
      if (address.internal) continue;
      if (/^(169\.254\.|0\.)/.test(address.address)) continue;
      if (/vethernet|virtualbox|vmware|loopback|tailscale|wsl|docker/i.test(name)) continue;
      result.push(address.address);
    }
  }
  return [...new Set(result)];
}

/**
 * Prefer the known main-Wi-Fi address, then the first private 192.168/10/172.16 range.
 * @param {string[]} ips
 * @returns {string|undefined}
 */
function pickPreferred(ips) {
  const known = '192.168.3.30';
  if (ips.includes(known)) return known;
  const privateIp = ips.find((ip) => /^192\.168\./.test(ip)) ?? ips.find((ip) => /^10\./.test(ip)) ?? ips.find((ip) => /^172\.(1[6-9]|2\d|3[01])\./.test(ip));
  return privateIp ?? ips[0];
}

/** @returns {string} */
export function safeHostname() {
  try {
    return os.hostname() || 'localhost';
  } catch {
    return 'localhost';
  }
}
