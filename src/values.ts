import { readFileSync } from 'node:fs'
import { CliError } from './errors.ts'

/** One `path=value` argument. */
export interface Assignment {
  path: string
  value: unknown
  /** True for `path:=json`, false for `path=text`. */
  json: boolean
}

/** Reads `path=text`, `path:=json` and `path=@file`. */
export function parseAssignment(argument: string): Assignment {
  // The first "=" outside brackets splits it, because a path can hold a selector such as [alias=title].
  let depth = 0
  let at = -1
  for (let i = 0; i < argument.length && at < 0; i++) {
    if (argument[i] === '[') depth++
    else if (argument[i] === ']') depth--
    else if (argument[i] === '=' && depth === 0) at = i
  }
  const json = argument[at - 1] === ':'
  const path = argument.slice(0, json ? at - 1 : at)
  if (at < 1 || !path) throw new CliError(`"${argument}" is not name=value. Use name=text, name:=json or name=@file.`)
  const raw = argument.slice(at + 1)
  const text = raw.startsWith('@') ? readInput(raw.slice(1)) : raw
  if (!json) return { path, value: text, json }
  return { path, value: parseJson(text, path), json }
}

export function parseJson(text: string, label: string): any {
  try {
    return JSON.parse(text)
  } catch (error) {
    throw new CliError(`${label} is not valid JSON: ${(error as Error).message}`)
  }
}

export function readInput(path: string): string {
  try {
    return readFileSync(path === '-' ? 0 : path, 'utf8')
  } catch {
    throw new CliError(`Cannot read the file "${path}". For text that starts with @, use name:='"@text"'.`)
  }
}

type Step = string | number | { key: string; value: string }

/** Splits `properties[alias=title].name` or `items.0.name` into steps. */
export function parsePath(path: string): Step[] {
  const steps: Step[] = []
  for (const match of path.matchAll(/\[([^\]=]+)=([^\]]*)\]|\[(\d+)\]|([^.[\]]+)/g)) {
    if (match[1]) steps.push({ key: match[1], value: match[2]! })
    else steps.push(/^\d+$/.test(match[3] ?? match[4]!) ? Number(match[3] ?? match[4]) : match[4]!)
  }
  if (!steps.length) throw new CliError(`"${path}" is not a path.`)
  return steps
}

const keyOf = (target: any, step: Step, path: string): string | number => {
  if (typeof step !== 'object') {
    if (Array.isArray(target) && typeof step !== 'number') throw new CliError(`${path}: use an index or a selector such as [alias=title] on a list, not "${step}".`)
    return step
  }
  const index = Array.isArray(target) ? target.findIndex((item) => String(item?.[step.key]) === step.value) : -1
  if (index < 0) throw new CliError(`${path}: no item with ${step.key}=${step.value}.`)
  return index
}

/** Changes `root` in place: sets the value at the path, adds it to the list there, or removes it. */
export function change(root: any, path: string, action: 'set' | 'add' | 'unset', value?: unknown) {
  const steps = parsePath(path)
  let target = root
  for (const [i, step] of steps.slice(0, -1).entries()) {
    const key = keyOf(target, step, path)
    target[key] ??= typeof steps[i + 1] === 'number' ? [] : {}
    target = target[key]
    if (typeof target !== 'object') throw new CliError(`${path}: "${String(key)}" is a single value, so nothing can be set inside it.`)
  }
  const last = keyOf(target, steps.at(-1)!, path)
  if (action === 'set') {
    if (Array.isArray(target) && (last as number) > target.length) throw new CliError(`${path}: the list has ${target.length} items.`)
    target[last] = value
  } else if (action === 'add') {
    target[last] ??= []
    if (!Array.isArray(target[last])) throw new CliError(`${path} is not a list.`)
    target[last].push(value)
  } else if (Array.isArray(target)) {
    if ((last as number) >= target.length) throw new CliError(`${path}: the list has ${target.length} items.`)
    target.splice(last as number, 1)
  } else {
    if (!(last in target)) throw new CliError(`${path} is not set.`)
    delete target[last]
  }
}

/** Keeps only the listed paths. Lists are walked, so `items.name` picks the name of every item. */
export function pick(value: any, paths: string[]): any {
  if (Array.isArray(value)) return value.map((v) => pick(v, paths))
  if (!value || typeof value !== 'object') return value
  const groups = new Map<string, string[]>()
  for (const path of paths) {
    // A whole key wins over a split, for keys that hold a dot.
    const [head, rest] = path in value ? [path, ''] : [path.split('.')[0]!, path.split('.').slice(1).join('.')]
    groups.set(head, [...(groups.get(head) ?? []), rest])
  }
  const result: Record<string, unknown> = {}
  for (const [head, rest] of groups) {
    if (head in value) result[head] = rest.includes('') ? value[head] : pick(value[head], rest)
  }
  return result
}

const identity = (item: any): string | undefined => {
  if (!item || typeof item !== 'object') return undefined
  const variant = `${item.culture ? `@${item.culture}` : ''}${item.segment ? `#${item.segment}` : ''}`
  if (item.alias) return `${item.alias}${variant}`
  if (item.key ?? item.id) return String(item.key ?? item.id)
  return 'culture' in item && 'name' in item ? variant || 'invariant' : undefined
}

const text = (value: unknown): string => JSON.stringify(value) ?? 'nothing'

/** Shortens two long strings around the first place they differ. */
function around(before: string, after: string, width = 240): [string, string] {
  if (before.length <= width && after.length <= width) return [before, after]
  let start = 0
  while (start < before.length && before[start] === after[start]) start++
  const from = Math.max(0, start - 40)
  const cut = (s: string) => `${from ? '...' : ''}${s.slice(from, from + width)}${from + width < s.length ? '...' : ''}`
  return [cut(before), cut(after)]
}

/** The differences between two values, one block per changed path. */
export function diff(before: any, after: any, path = ''): string[] {
  if (text(before) === text(after)) return []
  const at = path || '(all)'
  if (Array.isArray(before) && Array.isArray(after)) {
    const a = before.map(identity)
    const b = after.map(identity)
    const named = [...a, ...b].every(Boolean) && new Set(a).size === a.length && new Set(b).size === b.length
    if (named) {
      const lines = [...new Set([...a, ...b])].flatMap((id) => diff(before[a.indexOf(id)], after[b.indexOf(id)], `${path}[${id}]`))
      return lines.length ? lines : [`~ ${at}: new order`]
    }
    return Array.from({ length: Math.max(before.length, after.length) }).flatMap((_, i) => diff(before[i], after[i], `${path}[${i}]`))
  }
  if (before && after && typeof before === 'object' && typeof after === 'object' && !Array.isArray(before) && !Array.isArray(after)) {
    return [...new Set([...Object.keys(before), ...Object.keys(after)])].flatMap((k) => diff(before[k], after[k], path ? `${path}.${k}` : k))
  }
  const [from, to] = around(text(before), text(after))
  return [at, ...(before === undefined ? [] : [`  - ${from}`]), ...(after === undefined ? [] : [`  + ${to}`])]
}
