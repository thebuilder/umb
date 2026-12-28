import { gunzipSync as gunzip, gzipSync as gzip, strToU8 } from 'fflate'

export const gunzipSync = (data: Uint8Array) => Buffer.from(gunzip(data) as any)
export const gzipSync = (data: string) => gzip(strToU8(data), { level: 1 })
