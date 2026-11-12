/**
 * TLS material adapter.
 *
 * `mode: 'auto'` reuses `$DSH_HOME/dsh-remote/tls/{cert,key}.pem`, generating a
 * self-signed P-256 certificate on first run (825 days, SANs = every local IPv4
 * + 127.0.0.1 + localhost + host name). Generation prefers the system `openssl`
 * binary (the desktop ships an MSYS build) and falls back to the dependency-free
 * `x509.js` generator when that binary cannot be spawned, so the gateway starts
 * even in restricted environments.
 *
 * The SPKI SHA-256 (base64url) is the fingerprint pinned by the App and shown in
 * the pairing payload; it is never derived from the certificate bytes alone.
 */

import { X509Certificate } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createSelfSignedCertificate } from './x509.js';
import { spkiSha256Base64Url } from '../auth/signature.js';

const KNOWN_OPENSSL_PATHS = [
  'C:\\Users\\86178\\AndroidDev\\git\\usr\\bin\\openssl.exe',
  'C:\\Program Files\\Git\\usr\\bin\\openssl.exe',
  'C:\\Program Files\\Git\\mingw64\\bin\\openssl.exe',
  'C:\\Windows\\System32\\openssl.exe',
];

/**
 * @param {{error: Function, warn: Function, info: Function}} log
 * @returns {string|null}
 */
export function findOpenSsl(log) {
  const fromEnv = process.env.DSH_OPENSSL;
  const candidates = [fromEnv, ...KNOWN_OPENSSL_PATHS, 'openssl'].filter(Boolean);
  for (const candidate of candidates) {
    try {
      if (candidate !== 'openssl' && !fs.existsSync(candidate)) continue;
      const output = execFileSync(candidate, ['version'], {
        timeout: 10_000,
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
      });
      if (/OpenSSL/i.test(String(output))) return candidate;
    } catch {
      // ENOENT / EPERM / non-zero: try the next candidate.
    }
  }
  log.warn('dsh-remote: openssl not runnable; using the built-in certificate generator');
  return null;
}

/**
 * @param {object} options
 * @param {string} options.dataDir       plugin data dir (`.../dsh-remote`)
 * @param {{mode: 'auto'|'files'|'off', certFile?: string|null, keyFile?: string|null}} options.tls
 * @param {{ips: string[], dns: string[]}} options.sans
 * @param {{error: Function, warn: Function, info: Function}} options.log
 * @param {() => number} [options.now]
 */
export function createTlsManager(options) {
  const { dataDir, tls, sans, log } = options;
  const now = options.now ?? Date.now;

  /**
   * @returns {Promise<{mode: 'auto'|'files'|'off', secure: boolean, key: string|Buffer|null, cert: string|Buffer|null, spkiSha256: string|null, source: string, certFile: string|null, keyFile: string|null, notAfter: number|null}>}
   */
  async function load() {
    if (tls.mode === 'off') {
      log.warn('dsh-remote: TLS is OFF - the gateway is plain HTTP (loopback/Tailscale debugging only)');
      return { mode: 'off', secure: false, key: null, cert: null, spkiSha256: null, source: 'off', certFile: null, keyFile: null, notAfter: null };
    }
    if (tls.mode === 'files') {
      return loadFiles(tls.certFile, tls.keyFile);
    }
    return loadOrCreateAuto();
  }

  /**
   * @param {string|null|undefined} certFile
   * @param {string|null|undefined} keyFile
   */
  function loadFiles(certFile, keyFile) {
    if (!certFile || !keyFile) throw new Error('dsh-remote tls.mode="files" requires certFile and keyFile');
    const cert = fs.readFileSync(certFile, 'utf8');
    const key = fs.readFileSync(keyFile, 'utf8');
    const parsed = new X509Certificate(cert);
    const spkiSha256 = spkiSha256Base64Url(parsed.publicKey.export({ type: 'spki', format: 'der' }));
    return {
      mode: 'files',
      secure: true,
      key,
      cert,
      spkiSha256,
      source: 'files',
      certFile,
      keyFile,
      notAfter: Date.parse(parsed.validTo),
    };
  }

  async function loadOrCreateAuto() {
    const directory = path.join(dataDir, 'tls');
    const certFile = path.join(directory, 'cert.pem');
    const keyFile = path.join(directory, 'key.pem');

    if (fs.existsSync(certFile) && fs.existsSync(keyFile)) {
      try {
        const loaded = loadFiles(certFile, keyFile);
        if (loaded.notAfter !== null && loaded.notAfter <= now() + 24 * 60 * 60 * 1000) {
          log.warn('dsh-remote: TLS certificate expires at %s; regenerating', new Date(loaded.notAfter).toISOString());
        } else {
          log.info('dsh-remote: reusing TLS certificate %s (fp %s)', certFile, loaded.spkiSha256.slice(0, 12));
          return { ...loaded, mode: 'auto', source: 'reused' };
        }
      } catch (error) {
        log.warn('dsh-remote: stored TLS material is invalid (%s); regenerating', String(error && error.message));
      }
    }

    fs.mkdirSync(directory, { recursive: true });
    const openssl = findOpenSsl(log);
    /** @type {{privateKeyPem: string, certificatePem: string, spkiSha256: string, notAfter: number} | null} */
    let generated = null;
    let source = 'internal';
    if (openssl) {
      try {
        generated = generateWithOpenSsl(openssl, { certFile, keyFile, sans, log });
        source = 'openssl';
      } catch (error) {
        log.warn('dsh-remote: openssl certificate generation failed (%s); falling back to the built-in generator', String(error && error.message));
      }
    }
    if (!generated) {
      const internal = createSelfSignedCertificate({
        dnsNames: sans.dns,
        ipAddresses: sans.ips,
        commonName: 'dsh-remote',
        now,
      });
      writeMaterial(certFile, keyFile, internal.certificatePem, internal.privateKeyPem);
      generated = internal;
    }
    const parsed = new X509Certificate(generated.certificatePem);
    const spkiSha256 = spkiSha256Base64Url(parsed.publicKey.export({ type: 'spki', format: 'der' }));
    log.info('dsh-remote: generated TLS certificate via %s (fp %s)', source, spkiSha256.slice(0, 12));
    return {
      mode: 'auto',
      secure: true,
      key: generated.privateKeyPem,
      cert: generated.certificatePem,
      spkiSha256,
      source,
      certFile,
      keyFile,
      notAfter: Date.parse(parsed.validTo),
    };
  }

  /**
   * @param {string} openssl
   * @param {{certFile: string, keyFile: string, sans: {ips: string[], dns: string[]}, log: any}} input
   */
  function generateWithOpenSsl(openssl, input) {
    const sanValue = [...input.sans.dns.map((name) => `DNS:${name}`), ...input.sans.ips.map((ip) => `IP:${ip}`)].join(',');
    const keyTemp = `${input.keyFile}.tmp`;
    const certTemp = `${input.certFile}.tmp`;
    try {
      execFileSync(
        openssl,
        [
          'req',
          '-x509',
          '-newkey',
          'ec',
          '-pkeyopt',
          'ec_paramgen_curve:prime256v1',
          '-nodes',
          '-keyout',
          keyTemp,
          '-out',
          certTemp,
          '-days',
          '825',
          '-subj',
          '/CN=dsh-remote',
          '-addext',
          `subjectAltName=${sanValue}`,
        ],
        { timeout: 30_000, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true },
      );
      const certPem = fs.readFileSync(certTemp, 'utf8');
      const privateKeyPem = fs.readFileSync(keyTemp, 'utf8');
      const parsed = new X509Certificate(certPem);
      const spkiSha256 = spkiSha256Base64Url(parsed.publicKey.export({ type: 'spki', format: 'der' }));
      try {
        fs.renameSync(certTemp, input.certFile);
        fs.renameSync(keyTemp, input.keyFile);
      } finally {
        safeUnlink(certTemp);
        safeUnlink(keyTemp);
      }
      return { privateKeyPem, certificatePem: certPem, spkiSha256, notAfter: Date.parse(parsed.validTo) };
    } catch (error) {
      safeUnlink(keyTemp);
      safeUnlink(certTemp);
      throw error;
    }
  }

  /**
   * @param {string} certFile
   * @param {string} keyFile
   * @param {string} certificatePem
   * @param {string} privateKeyPem
   */
  function writeMaterial(certFile, keyFile, certificatePem, privateKeyPem) {
    fs.writeFileSync(keyFile, privateKeyPem, { mode: 0o600 });
    fs.writeFileSync(certFile, certificatePem, { mode: 0o644 });
    try {
      fs.chmodSync(keyFile, 0o600);
    } catch {
      // Windows ignores POSIX modes; the file inherits the profile ACL.
    }
  }

  return { load };
}

/**
 * @param {string} file
 */
function safeUnlink(file) {
  try {
    fs.unlinkSync(file);
  } catch {
    // ignore
  }
}
