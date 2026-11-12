/**
 * Minimal self-contained X.509 v3 self-signed certificate generator.
 *
 * Produces a P-256 key + certificate with `basicConstraints`, `keyUsage`,
 * `extendedKeyUsage=serverAuth`, and SubjectAltName covering every local IPv4,
 * `127.0.0.1`, `localhost`, and the host name. Used as the fallback when the
 * system `openssl` binary cannot be spawned (see `tls.js`), and directly by the
 * tests so a temp TLS material set needs no external process.
 */

import { createHash, generateKeyPairSync, sign } from 'node:crypto';

const OID_ECDSA_WITH_SHA256 = '1.2.840.10045.4.3.2';
const OID_COMMON_NAME = '2.5.4.3';
const OID_BASIC_CONSTRAINTS = '2.5.29.19';
const OID_KEY_USAGE = '2.5.29.15';
const OID_EXT_KEY_USAGE = '2.5.29.37';
const OID_SUBJECT_ALT_NAME = '2.5.29.17';
const OID_SERVER_AUTH = '1.3.6.1.5.5.7.3.1';

/**
 * @param {number} length
 * @returns {Buffer}
 */
function derLength(length) {
  if (length < 0x80) return Buffer.from([length]);
  const bytes = [];
  let remaining = length;
  while (remaining > 0) {
    bytes.unshift(remaining & 0xff);
    remaining = Math.floor(remaining / 0x100);
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

/**
 * @param {number} tag
 * @param {Buffer} content
 * @returns {Buffer}
 */
function tlv(tag, content) {
  return Buffer.concat([Buffer.from([tag]), derLength(content.length), content]);
}

/** @param {...Buffer} children */
function sequence(...children) {
  return tlv(0x30, Buffer.concat(children));
}

/** @param {...Buffer} children */
function set(...children) {
  return tlv(0x31, Buffer.concat(children));
}

/**
 * @param {number|Buffer} value
 * @returns {Buffer}
 */
function integer(value) {
  let bytes;
  if (typeof value === 'number') {
    const chunks = [];
    let remaining = value;
    do {
      chunks.unshift(remaining & 0xff);
      remaining = Math.floor(remaining / 0x100);
    } while (remaining > 0);
    bytes = Buffer.from(chunks);
  } else {
    bytes = Buffer.from(value);
  }
  if (bytes.length === 0) bytes = Buffer.from([0]);
  if (bytes[0] & 0x80) bytes = Buffer.concat([Buffer.from([0]), bytes]);
  return tlv(0x02, bytes);
}

/**
 * @param {string} dotted
 * @returns {Buffer}
 */
function oid(dotted) {
  const parts = String(dotted).split('.').map(Number);
  const bytes = [40 * parts[0] + parts[1]];
  for (const part of parts.slice(2)) {
    const chunk = [];
    let value = part;
    do {
      chunk.unshift(value & 0x7f);
      value = Math.floor(value / 0x80);
    } while (value > 0);
    for (let index = 0; index < chunk.length - 1; index += 1) chunk[index] |= 0x80;
    bytes.push(...chunk);
  }
  return tlv(0x06, Buffer.from(bytes));
}

/** @param {string} text */
function utf8String(text) {
  return tlv(0x0c, Buffer.from(text, 'utf8'));
}

/** @param {Date} date */
function utcTime(date) {
  const pad = (value) => String(value).padStart(2, '0');
  const year = date.getUTCFullYear();
  const text = `${pad(year % 100)}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}${pad(
    date.getUTCHours(),
  )}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
  return tlv(0x17, Buffer.from(text, 'ascii'));
}

/**
 * @param {Buffer} content
 * @param {number} [unusedBits]
 */
function bitString(content, unusedBits = 0) {
  return tlv(0x03, Buffer.concat([Buffer.from([unusedBits]), content]));
}

/** @param {Buffer} content */
function octetString(content) {
  return tlv(0x04, content);
}

/**
 * @param {number} index
 * @param {Buffer} content
 */
function explicitTag(index, content) {
  return tlv(0xa0 + index, content);
}

/**
 * @param {string} oidText
 * @param {boolean} critical
 * @param {Buffer} value
 */
function extension(oidText, critical, value) {
  const parts = [oid(oidText)];
  if (critical) parts.push(Buffer.from([0x01, 0x01, 0xff]));
  parts.push(value);
  return sequence(...parts);
}

/**
 * @param {string} text
 * @returns {string} PEM block with 64-column base64
 */
function toPem(label, der) {
  const base64 = der.toString('base64').replace(/(.{64})/g, '$1\n').replace(/\n$/, '');
  return `-----BEGIN ${label}-----\n${base64}\n-----END ${label}-----\n`;
}

/**
 * Encode an IPv4 literal into its 4-byte network form.
 * @param {string} ip
 * @returns {Buffer|null}
 */
function ipv4Bytes(ip) {
  const parts = String(ip).split('.');
  if (parts.length !== 4) return null;
  const values = parts.map(Number);
  if (values.some((value) => !Number.isInteger(value) || value < 0 || value > 255)) return null;
  return Buffer.from(values);
}

/**
 * Create a self-signed P-256 certificate.
 *
 * @param {object} options
 * @param {string} [options.commonName]
 * @param {string[]} [options.dnsNames]  DNS SANs (e.g. `localhost`, host name)
 * @param {string[]} [options.ipAddresses] IPv4 SANs (e.g. `127.0.0.1`, LAN IP)
 * @param {number} [options.days]
 * @param {() => number} [options.now]
 * @returns {{privateKeyPem: string, certificatePem: string, spkiDer: Buffer, spkiSha256: string, serialHex: string, notAfter: number}}
 */
export function createSelfSignedCertificate(options = {}) {
  const commonName = options.commonName ?? 'dsh-remote';
  const days = options.days ?? 825;
  const now = options.now ?? Date.now;
  const notBefore = new Date(now() - 24 * 60 * 60 * 1000);
  const notAfter = new Date(now() + days * 24 * 60 * 60 * 1000);

  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const spkiDer = publicKey.export({ type: 'spki', format: 'der' });
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString('utf8');

  const serial = Buffer.from(createHash('sha256').update(spkiDer).digest().subarray(0, 16));
  serial[0] &= 0x7f;

  const name = sequence(set(sequence(oid(OID_COMMON_NAME), utf8String(commonName))));
  const algorithm = sequence(oid(OID_ECDSA_WITH_SHA256));

  /** @type {Buffer[]} */
  const generalNames = [];
  const dns = [...new Set((options.dnsNames ?? []).filter((value) => typeof value === 'string' && value))];
  for (const nameValue of dns) generalNames.push(tlv(0x82, Buffer.from(nameValue, 'ascii')));
  const ips = [...new Set((options.ipAddresses ?? []).filter((value) => typeof value === 'string' && value))];
  for (const address of ips) {
    const bytes = ipv4Bytes(address);
    if (bytes) generalNames.push(tlv(0x87, bytes));
  }

  const extensions = sequence(
    extension(OID_BASIC_CONSTRAINTS, true, octetString(sequence())),
    extension(OID_KEY_USAGE, true, octetString(bitString(Buffer.from([0x80]), 7))),
    extension(OID_EXT_KEY_USAGE, false, octetString(sequence(oid(OID_SERVER_AUTH)))),
    extension(OID_SUBJECT_ALT_NAME, false, octetString(sequence(...generalNames))),
  );

  const tbsCertificate = sequence(
    explicitTag(0, integer(2)),
    integer(serial),
    algorithm,
    name,
    sequence(utcTime(notBefore), utcTime(notAfter)),
    name,
    spkiDer,
    explicitTag(3, extensions),
  );

  const signature = sign('sha256', tbsCertificate, privateKey);
  const certificate = sequence(tbsCertificate, algorithm, bitString(signature));

  return {
    privateKeyPem,
    certificatePem: toPem('CERTIFICATE', certificate),
    spkiDer,
    spkiSha256: createHash('sha256').update(spkiDer).digest('base64url'),
    serialHex: serial.toString('hex').toUpperCase(),
    notAfter: notAfter.getTime(),
  };
}
