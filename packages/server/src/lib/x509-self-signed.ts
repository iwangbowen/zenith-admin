/**
 * 生成 OIDC / SAML 共用的自签 RSA X.509 证书（DER 编码手写，无外部证书库依赖）。
 * 仅用于协议签名公钥分发（JWKS / SAML Metadata），不作为 CA 证书使用。
 */
import crypto from 'node:crypto';

function der(tag: number, content: Buffer): Buffer {
  const length = content.length;
  let lengthBytes: Buffer;
  if (length < 0x80) {
    lengthBytes = Buffer.from([length]);
  } else {
    const raw = Buffer.alloc(4);
    raw.writeUInt32BE(length, 0);
    let start = 0;
    while (start < raw.length - 1 && raw[start] === 0) start++;
    const bytes = raw.subarray(start);
    lengthBytes = Buffer.concat([Buffer.from([0x80 | bytes.length]), bytes]);
  }
  return Buffer.concat([Buffer.from([tag]), lengthBytes, content]);
}

const sequence = (...parts: Buffer[]) => der(0x30, Buffer.concat(parts));
const set = (...parts: Buffer[]) => der(0x31, Buffer.concat(parts));
const oid = (bytes: number[]) => der(0x06, Buffer.from(bytes));
const utf8String = (value: string) => der(0x0c, Buffer.from(value, 'utf8'));
const bitString = (value: Buffer) => der(0x03, Buffer.concat([Buffer.from([0]), value]));

function derInteger(value: Buffer): Buffer {
  let start = 0;
  while (start < value.length - 1 && value[start] === 0) start++;
  let body = value.subarray(start);
  if (body[0] & 0x80) body = Buffer.concat([Buffer.from([0]), body]);
  return der(0x02, body);
}

function utcTime(date: Date): Buffer {
  const pad = (n: number) => String(n).padStart(2, '0');
  const value = `${String(date.getUTCFullYear()).slice(-2)}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}${pad(
    date.getUTCHours(),
  )}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
  return der(0x17, Buffer.from(value, 'ascii'));
}

const OID_SHA256_WITH_RSA = [0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0b];
const OID_COMMON_NAME = [0x55, 0x04, 0x03];
const NULL_VALUE = Buffer.from([0x05, 0x00]);

function distinguishedName(commonName: string): Buffer {
  return sequence(set(sequence(oid(OID_COMMON_NAME), utf8String(commonName))));
}

export interface SelfSignedCertificateResult {
  certificatePem: string;
  serialNumber: string;
}

/** 使用 RSA 密钥对生成自签 X.509 证书 PEM */
export function createSelfSignedCertificate(
  privateKey: crypto.KeyObject,
  publicKey: crypto.KeyObject,
  commonName = 'Zenith SSO',
  validityYears = 10,
): SelfSignedCertificateResult {
  const now = Date.now();
  const notBefore = new Date(now - 5 * 60_000);
  const notAfter = new Date(now + validityYears * 365 * 24 * 60 * 60_000);
  const serial = crypto.randomBytes(16);
  serial[0] &= 0x7f;
  const serialNumber = serial.toString('hex');
  const algorithmIdentifier = sequence(oid(OID_SHA256_WITH_RSA), NULL_VALUE);
  const name = distinguishedName(commonName);
  const spki = publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
  const tbsCertificate = sequence(
    der(0xa0, derInteger(Buffer.from([2]))), // v3
    derInteger(serial),
    algorithmIdentifier,
    name,
    sequence(utcTime(notBefore), utcTime(notAfter)),
    name,
    spki,
  );
  const signature = crypto.sign('RSA-SHA256', tbsCertificate, privateKey);
  const certificateDer = sequence(tbsCertificate, algorithmIdentifier, bitString(signature));
  const base64 = certificateDer
    .toString('base64')
    .replace(/.{1,64}/g, '$&\n')
    .trim();
  return {
    certificatePem: `-----BEGIN CERTIFICATE-----\n${base64}\n-----END CERTIFICATE-----\n`,
    serialNumber,
  };
}

/** 从私钥 PEM 推导公钥并生成证书（密钥服务启动生成新密钥时复用） */
export function createSelfSignedCertificateFromPem(
  privateKeyPem: string,
  commonName = 'Zenith SSO',
): SelfSignedCertificateResult {
  const privateKey = crypto.createPrivateKey(privateKeyPem);
  const publicKey = crypto.createPublicKey(privateKey);
  return createSelfSignedCertificate(privateKey, publicKey, commonName);
}
