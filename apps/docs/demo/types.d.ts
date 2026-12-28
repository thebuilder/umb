declare module '*.gz' {
  const bytes: Uint8Array
  export default bytes
}
declare module '*/SKILL.md' {
  const text: string
  export default text
}
declare module '*/site.json' {
  const content: any
  export default content
}
declare module '@pkgjs/parseargs' {
  export { parseArgs } from 'node:util'
}
