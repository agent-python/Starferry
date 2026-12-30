import { X509Certificate, createPrivateKey } from 'node:crypto'
import { generate } from 'selfsigned'

export type Identity = { cert: string; key: string }
export const fingerprint = (cert: string | Buffer) =>
  new X509Certificate(cert).fingerprint256.replace(/:/g, '').toLowerCase()
export async function identity(address: string, previous?: Identity): Promise<Identity> {
  if (previous) {
    try {
      const x = new X509Certificate(previous.cert)
      if (
        x.checkIP(address) &&
        Date.parse(x.validTo) > Date.now() + 86400000 &&
        x.checkPrivateKey(createPrivateKey(previous.key))
      )
        return previous
    } catch {
      /* Discard an unreadable or incomplete local certificate. */
    }
  }
  const pems = await generate([{ name: 'commonName', value: 'Starferry LAN' }], {
    keyType: 'ec',
    curve: 'P-256',
    algorithm: 'sha256',
    notBeforeDate: new Date(Date.now() - 60_000),
    notAfterDate: new Date(Date.now() + 180 * 86400000),
    extensions: [
      { name: 'basicConstraints', cA: false, critical: true },
      { name: 'keyUsage', digitalSignature: true, critical: true },
      { name: 'extKeyUsage', serverAuth: true },
      { name: 'subjectAltName', altNames: [{ type: 7, ip: address }] },
    ],
  })
  return { cert: pems.cert, key: pems.private }
}
