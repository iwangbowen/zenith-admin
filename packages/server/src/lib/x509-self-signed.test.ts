import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createSelfSignedCertificate } from './x509-self-signed';

describe('自签 X.509 证书生成', () => {
  it('生成的 PEM 可被 Node X509Certificate 解析且有效期内', () => {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const { certificatePem } = createSelfSignedCertificate(privateKey, publicKey, 'Zenith Test');
    const cert = new crypto.X509Certificate(certificatePem);
    expect(cert.subject).toContain('CN=Zenith Test');
    expect(cert.issuer).toContain('CN=Zenith Test');
    expect(new Date(cert.validFrom).getTime()).toBeLessThan(Date.now());
    expect(new Date(cert.validTo).getTime()).toBeGreaterThan(Date.now());
    expect(cert.verify(publicKey)).toBe(true);
  });
});
