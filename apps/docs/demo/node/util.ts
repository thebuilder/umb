export { parseArgs } from '@pkgjs/parseargs'

const codes: Record<string, [number, number]> = { bold: [1, 22], dim: [2, 22], red: [31, 39], green: [32, 39], yellow: [33, 39], blue: [34, 39], magenta: [35, 39] }
export const styleText = (format: string, text: string) => `\x1b[${codes[format]![0]}m${text}\x1b[${codes[format]![1]}m`
export const stripVTControlCharacters = (text: string) => text.replace(/\x1b\[[\d;]*m/g, '')
