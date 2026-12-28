import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'

export const createHash = (_name: 'sha256') => {
  const hash = sha256.create()
  const self = { update: (text: string) => (hash.update(new TextEncoder().encode(text)), self), digest: (_as: 'hex') => bytesToHex(hash.digest()) }
  return self
}
export const randomUUID = () => crypto.randomUUID()
