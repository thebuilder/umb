import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

// The favicon lives in public/ so Blume links it by URL. In the docs root it would be inlined in every page's
// head, which pushes the og: tags past the 32 KB Slack reads, so links would get no preview.
const publicDir = fileURLToPath(new URL('../public/', import.meta.url))
await sharp(`${publicDir}logo-mark.svg`).resize(256, 256).png().toFile(`${publicDir}favicon.png`)
