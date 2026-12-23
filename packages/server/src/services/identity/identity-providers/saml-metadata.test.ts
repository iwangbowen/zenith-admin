import { describe, expect, it } from 'vitest';
import { HTTPException } from 'hono/http-exception';
import { buildSamlSpMetadata, parseSamlIdpMetadata, splitSamlCertificates } from './saml-metadata';

const CERT_1 = `-----BEGIN CERTIFICATE-----
MIIDBzCCAe+gAwIBAgIUGyzQBpn0yM7iU1/QXEFNvaVVa6wwDQYJKoZIhvcNAQEL
BQAwEzERMA8GA1UEAwwIbW9jay1pZHAwHhcNMjYxMjIzMDM0MzQyWhcNMjcxMjIz
MDM0MzQyWjATMREwDwYDVQQDDAhtb2NrLWlkcDCCASIwDQYJKoZIhvcNAQEBBQAD
ggEPADCCAQoCggEBANIp88y3oxiLhG6Inz1ZBD4rtayy9mXzlgkF6FJEz4npOiGy
sTC4GRGt+x7zuC3A6i7nE42CRtblOwslA0ZWq+pK3oIy9ULSI9aDpk2vx5Pn/oy6
qPKwPDg6EMipooMMFQtj9gong8Q2dE4FTIz+0HuxkwB/XYfNqRC1JrRayYYWKao+
dSurox//5SRMDHa8dHPsdyquDvIXDBaP1RiaSLRMsern8HwjDJV6fWkqMP0ooARE
3926TOP+WkwvzWIjaNL1MyqU//vhRDKW5rpYAO2JWvG8VXeCVaPcyc9vYGZ98JCJ
ScVu7mdF7lTuoHCzUFpA2/x4uxDFB0JErLjdq6MCAwEAAaNTMFEwHQYDVR0OBBYE
FLOzvjuHu5rNaNahh9hL+797GlINMB8GA1UdIwQYMBaAFLOzvjuHu5rNaNahh9hL
+797GlINMA8GA1UdEwEB/wQFMAMBAf8wDQYJKoZIhvcNAQELBQADggEBAG6yJuWg
4vo6YqAXVuXDYCnaRabEX7qD+DAQtxjODZ807Yj3ARRWJJz6vriOlj6aHckKtktp
4vJTuhgHe1T/yW0oQjreEFqD3X5phaaQ19z640m5mYVS24N5UH/KwygX2emMYp0+
goomfuizvqBAVGJdj48pQqGx8zoHoPMj2tPoSKOcPLXWlQqgCeOvxdEGpUhIgVih
xGxGSSB0tf7GUkAmt0W/tGcZO3JBMhmT6dzN8bu+yaH4S9Y0qlf5pxI3J9eJtTQN
3VVBDNHUG/EX/F6aVuwfZwihwkr6jpuvNc+i2GUW8tN2PBLKBpktx2gm9K4WOAv6
Ha4nm4Qh2Ja65z0=
-----END CERTIFICATE-----`;

const CERT_2 = `-----BEGIN CERTIFICATE-----
MIIDCzCCAfOgAwIBAgIUO+g8bCWQWdNYsmwI0Qq/KLIlb4IwDQYJKoZIhvcNAQEL
BQAwFTETMBEGA1UEAwwKbW9jay1pZHAtMjAeFw0yNjEyMjMwODI4NThaFw0yNzEy
MjMwODI4NThaMBUxEzARBgNVBAMMCm1vY2staWRwLTIwggEiMA0GCSqGSIb3DQEB
AQUAA4IBDwAwggEKAoIBAQCxF47ubrZeAvDnpGG1T7kC8yHqt32gQ75NtcXEJ74J
TECVnPGpZLCT5ERSvyTPJ5PT7QpL6JGhV6NYD67RTLpG/V84Xsqqez27k52W6RCZ
Dbm0vNImMUaPRTMilPUR9Zvj01ASj5Rzyo2a4cXJe0SDH3Dx1BHpHku8LM9EggC/
hDi9Mk/0DFn2yfawrfxRQMv4ZMi88xSd7YuKBTd6lk8qoIHlToeILrMKPUWm08Lc
hLMkQRqpX9UYpSOGUc+Qqna1idJ4TRh7CTEcaGNO+44CSd+pemfsklaZTDN025aZ
mshFCC6BGrGRz3JYoHTF4X6aUgOUd6HLnKUn0o7Jur2jAgMBAAGjUzBRMB0GA1Ud
DgQWBBSCl5Ynrd1Yl+ztv7ycNRbk8U2bvDAfBgNVHSMEGDAWgBSCl5Ynrd1Yl+zt
v7ycNRbk8U2bvDAPBgNVHRMBAf8EBTADAQH/MA0GCSqGSIb3DQEBCwUAA4IBAQCZ
wxb0csm3ocYP6jG+TI/mJ/tnu/k8vy3l9s4IxOklMfzjxliRajeArltXW7vtasEW
aYd9uM2ap8a8cgG9aiEsUXeJC0224B8ZulLkENTyH41hvgwr0hi0b2HENXWtWlqZ
Bn4x+0LMf5P8UzJGbYLrlYBnWheHch6Obw27vjbFKtFEURXWC1KDUY3HIL6TndhD
xA6wFUqnhVd3byFntdMexC6AUE70k+IqjIAJGdusy1/w+JpIpvwsdroyoixLslGH
v8hN4kbwivn2hNaf7sLhn0MTlNohmWHUDDDbbgd0U0VbdyF5uP0oDo+/4ytomPmg
TiaDB8Rz7NZaCdjxgeQa
-----END CERTIFICATE-----`;

function certBase64(pem: string): string {
  return pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
}

function metadataXml(options: { certs?: string[]; ssoUrl?: string; entityId?: string } = {}) {
  const certs = options.certs ?? [CERT_1];
  const certXml = certs
    .map(
      (cert) =>
        `<md:KeyDescriptor use="signing"><ds:KeyInfo><ds:X509Data><ds:X509Certificate>${certBase64(cert)}</ds:X509Certificate></ds:X509Data></ds:KeyInfo></md:KeyDescriptor>`,
    )
    .join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" xmlns:ds="http://www.w3.org/2000/09/xmldsig#" entityID="${options.entityId ?? 'https://idp.example.com/saml'}">
  <md:IDPSSODescriptor protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">
    ${certXml}
    <md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="${options.ssoUrl ?? 'https://idp.example.com/sso'}"/>
  </md:IDPSSODescriptor>
</md:EntityDescriptor>`;
}

async function expectHttpError(fn: () => unknown) {
  try {
    fn();
    expect.unreachable('should have thrown');
  } catch (err) {
    expect(err).toBeInstanceOf(HTTPException);
    expect((err as HTTPException).status).toBe(400);
  }
}

describe('SAML Metadata 解析与导出', () => {
  it('解析 IdP Metadata：EntityID、Redirect SSO 与多张签名证书', () => {
    const parsed = parseSamlIdpMetadata(metadataXml({ certs: [CERT_1, CERT_2] }));
    expect(parsed.issuer).toBe('https://idp.example.com/saml');
    expect(parsed.ssoUrl).toBe('https://idp.example.com/sso');
    expect(parsed.certificates).toEqual([CERT_1, CERT_2]);
  });

  it('拆分多证书文本并去重，兼容单张证书', () => {
    expect(splitSamlCertificates(`${CERT_1}\n${CERT_2}\n${CERT_1}`)).toEqual([CERT_1, CERT_2]);
    expect(splitSamlCertificates(CERT_1)).toEqual([CERT_1]);
    expect(splitSamlCertificates('')).toEqual([]);
  });

  it('导出 SP Metadata 包含实体、ACS 与签名要求并对 XML 转义', () => {
    const result = buildSamlSpMetadata({ samlEntityId: 'https://sp.example.com/saml?a=1&b="2"' });
    expect(result.entityId).toBe('https://sp.example.com/saml?a=1&b="2"');
    expect(result.acsUrl).toMatch(/\/api\/auth\/enterprise\/saml\/acs$/);
    expect(result.metadataXml).toContain('entityID="https://sp.example.com/saml?a=1&amp;b=&quot;2&quot;"');
    expect(result.metadataXml).toContain('WantAssertionsSigned="true"');
    expect(result.metadataXml).toContain(result.acsUrl);
  });

  it('缺少 IDPSSODescriptor / SSO URL / 合法证书时拒绝', async () => {
    await expectHttpError(() => parseSamlIdpMetadata('<root/>'));
    await expectHttpError(() => parseSamlIdpMetadata(metadataXml({ ssoUrl: 'not-a-url' })));
    await expectHttpError(() => parseSamlIdpMetadata(metadataXml({ certs: [] })));
    await expectHttpError(() => parseSamlIdpMetadata('<!DOCTYPE foo><root/>'));
    await expectHttpError(() => buildSamlSpMetadata({ samlEntityId: null }));
  });
});
