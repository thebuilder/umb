import { readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

// The icons live in public/ so Blume links them by URL. In the docs root they would be inlined in every page's
// head, which pushes the og: tags past the 32 KB Slack reads, so links would get no preview.
const publicDir = fileURLToPath(new URL('../public/', import.meta.url))
await sharp(`${publicDir}logo-mark.svg`).resize(256, 256).png().toFile(`${publicDir}favicon.png`)

// favicon.svg is drawn by hand for small sizes. The icons below put that mark on a dark tile.
const favicon = await readFile(`${publicDir}favicon.svg`, 'utf8')
const tile = (size, { mark, radius }) => {
  const offset = (64 - mark) / 2
  const nested = favicon.replace('<svg ', `<svg x="${offset}" y="${offset}" width="${mark}" height="${mark}" `)
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 64 64">
    <rect width="64" height="64" rx="${radius}" fill="#15152e"/>${nested}</svg>`
  return sharp(Buffer.from(svg)).png()
}

// iOS rounds the corners itself and shows transparency as black, so this one is square and opaque.
await tile(180, { mark: 36, radius: 0 }).removeAlpha().toFile(`${publicDir}apple-touch-icon.png`)

// For browsers without SVG icons, and for anything that asks for /favicon.ico directly.
const sizes = [16, 32, 48]
const images = await Promise.all(sizes.map((size) => tile(size, { mark: 54, radius: 12 }).toBuffer()))
await writeFile(`${publicDir}favicon.ico`, ico(sizes, images))

/** An .ico file: a 6-byte header, a 16-byte entry for each image, then the PNGs. */
function ico(sizes, images) {
  const header = Buffer.alloc(6 + 16 * images.length)
  header.writeUInt16LE(1, 2) // type: icon
  header.writeUInt16LE(images.length, 4)
  let offset = header.length
  images.forEach((image, index) => {
    const entry = 6 + 16 * index
    header.writeUInt8(sizes[index], entry) // width
    header.writeUInt8(sizes[index], entry + 1) // height
    header.writeUInt16LE(1, entry + 4) // colour planes
    header.writeUInt16LE(32, entry + 6) // bits per pixel
    header.writeUInt32LE(image.length, entry + 8)
    header.writeUInt32LE(offset, entry + 12)
    offset += image.length
  })
  return Buffer.concat([header, ...images])
}
