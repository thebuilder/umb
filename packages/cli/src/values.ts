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

/** Splits `properties[alias=title].name`, `items.0.name` or `layout["Umbraco.BlockList"]` into steps. */
export function parsePath(path: string): Step[] {
  const steps: Step[] = []
  for (const match of path.matchAll(/\["([^"]+)"\]|\[([^\]=]+)=([^\]]*)\]|\[(\d+)\]|([^.[\]]+)/g)) {
    if (match[1]) steps.push(match[1])
    else if (match[2]) steps.push({ key: match[2], value: match[3]! })
    else steps.push(/^\d+$/.test(match[4] ?? match[5]!) ? Number(match[4] ?? match[5]) : match[5]!)
  }
  if (!steps.length) throw new CliError(`"${path}" is not a path.`)
  return steps
}

const keyOf = (target: any, step: Step, path: string): string | number => {
  if (typeof step !== 'object') {
    if (Array.isArray(target) && typeof step !== 'number') throw new CliError(`${path}: use an index or a selector such as [alias=title] on a list, not "${step}".`)
    return step
  }
  const matches = Array.isArray(target) ? target.flatMap((item, i) => (String(item?.[step.key]) === step.value ? [i] : [])) : []
  if (!matches.length) throw new CliError(`${path}: no item with ${step.key}=${step.value}.`)
  if (matches.length > 1) throw new CliError(`${path}: ${matches.length} items have ${step.key}=${step.value}. Use an index: ${matches.map((i) => `[${i}]`).join(', ')}.`)
  return matches[0]!
}

/** Joins steps that are one key with a dot in it, such as `Umbraco.BlockList`, when the target has that key. */
function joinKey(target: any, steps: Step[], i: number) {
  if (!target || typeof target !== 'object' || Array.isArray(target) || typeof steps[i] !== 'string' || steps[i] in target) return
  for (let end = i + 1; end < steps.length && typeof steps[end] !== 'object'; end++) {
    const key = steps.slice(i, end + 1).join('.')
    if (key in target) return void steps.splice(i, end + 1 - i, key)
  }
}

/** Changes `root` in place: sets the value at the path, adds it to the list there, or removes it. */
export function change(root: any, path: string, action: 'set' | 'add' | 'unset', value?: unknown) {
  const steps = parsePath(path)
  let target = root
  joinKey(target, steps, 0)
  for (let i = 0; i < steps.length - 1; i++) {
    const key = keyOf(target, steps[i]!, path)
    target[key] ??= typeof steps[i + 1] === 'number' ? [] : {}
    target = target[key]
    if (typeof target !== 'object') throw new CliError(`${path}: "${String(key)}" is a single value, so nothing can be set inside it.`)
    joinKey(target, steps, i + 1)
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

/** The fields that are there, when no item has the picked path. Nothing when it is there, or when an empty list leaves it open. */
export function missing(value: any, path: string): string[] | undefined {
  if (Array.isArray(value)) {
    const found = value.map((v) => missing(v, path))
    return found.length && found.every(Boolean) ? [...new Set(found.flat() as string[])] : undefined
  }
  if (!value || typeof value !== 'object' || path in value) return undefined
  const [head, ...rest] = path.split('.')
  return head! in value && rest.length ? missing(value[head!], rest.join('.')) : head! in value ? undefined : Object.keys(value).slice(0, 20)
}

/** What makes two list items the same one: the id first, because an alias can change. */
const keyOfItem = (item: any): string | undefined => (typeof item?.id === 'string' && item.alias ? item.id : identity(item))

const identity = (item: any): string | undefined => {
  if (!item || typeof item !== 'object') return undefined
  const variant = `${item.culture ? `@${item.culture}` : ''}${item.segment ? `#${item.segment}` : ''}`
  if (item.alias) return `${item.alias}${variant}`
  if (item.contentKey) return `${item.contentKey}${variant}`
  if (item.key ?? item.id) return String(item.key ?? item.id)
  return 'culture' in item && 'name' in item ? variant || 'invariant' : undefined
}

const text = (value: unknown): string => JSON.stringify(value) ?? 'nothing'

/** Shortens two long strings to the part that differs, and says when even that is cut. */
function around(before: string, after: string, width = 240): [string, string] {
  if (before.length <= width && after.length <= width) return [before, after]
  let start = 0
  while (start < before.length && before[start] === after[start]) start++
  let same = 0
  while (same < Math.min(before.length, after.length) - start && before[before.length - 1 - same] === after[after.length - 1 - same]) same++
  const from = Math.max(0, start - 40)
  const cut = (s: string) => {
    const end = from + width
    const left = s.length - same - end
    return `${from ? '...' : ''}${s.slice(from, end)}${end < s.length ? '...' : ''}${left > 0 ? ` (${left} more changed characters)` : ''}`
  }
  return [cut(before), cut(after)]
}

/** The differences between two values, one block per changed path. */
export function diff(before: any, after: any, path = ''): string[] {
  if (text(before) === text(after)) return []
  const at = path || '(all)'
  if (Array.isArray(before) && Array.isArray(after)) {
    const a = before.map(keyOfItem)
    const b = after.map(keyOfItem)
    const named = [...a, ...b].every(Boolean) && new Set(a).size === a.length && new Set(b).size === b.length
    if (named) {
      const lines = [...new Set([...a, ...b])].flatMap((id) => {
        const [from, to] = [before[a.indexOf(id)], after[b.indexOf(id)]]
        return diff(from, to, `${path}[${identity(from ?? to)}]`)
      })
      const moved = a.filter((id) => b.includes(id)).join() !== b.filter((id) => a.includes(id)).join()
      return moved ? [...lines, `~ ${at}: new order`] : lines
    }
    return Array.from({ length: Math.max(before.length, after.length) }).flatMap((_, i) => diff(before[i], after[i], `${path}[${i}]`))
  }
  if (before && after && typeof before === 'object' && typeof after === 'object' && !Array.isArray(before) && !Array.isArray(after)) {
    return [...new Set([...Object.keys(before), ...Object.keys(after)])].flatMap((k) => diff(before[k], after[k], path ? `${path}.${k}` : k))
  }
  const [from, to] = around(text(before), text(after))
  return [at, ...(before === undefined ? [] : [`  - ${from}`]), ...(after === undefined ? [] : [`  + ${to}`])]
}

/** The nearest word in a list, for a typo. */
export function nearest(word: string, words: string[]): string | undefined {
  const distance = (a: string, b: string) => {
    let row = Array.from({ length: b.length + 1 }, (_, i) => i)
    for (const [i, x] of [...a].entries()) row = row.reduce<number[]>((next, up, j) => [...next, j === 0 ? i + 1 : Math.min(up + 1, next[j - 1]! + 1, row[j - 1]! + (x === b[j - 1] ? 0 : 1))], [])
    return row.at(-1)!
  }
  const scored = words.map((w) => ({ w, far: w.toLowerCase().startsWith(word.toLowerCase()) ? 0.5 : distance(word.toLowerCase(), w.toLowerCase()) }))
  return scored.filter((s) => s.far <= 2).sort((a, b) => a.far - b.far)[0]?.w
}
