import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { type Client, managementApi } from './client.ts'
import { isAgent } from './config.ts'
import { withIds } from './content.ts'
import { CliError, Exit } from './errors.ts'
import { inBatch } from './help.ts'
import { limit, page, pipe, saveOutput } from './output.ts'
import { type Plan, PlanChanged, type Result, say, type WriteOptions } from './plan.ts'
import { confirm, keyboard } from './prompt.ts'
import { each } from './schema.ts'
import { bold, clean, diffLine, dim } from './style.ts'
import { readInput } from './values.ts'

export interface Line {
  /** Its number in the file, as an editor shows it. */
  number: number
  words: string[]
}

interface Command extends Line {
  /** It changes no type, so what types look like stays the same. */
  onlyContent: boolean
  culture?: string
  run: (hooks: WriteOptions) => Promise<unknown>
}

interface Failure {
  command: Command
  title: string
  error: CliError
  /** Some of it can be done, such as saved and not published. */
  partly: boolean
  /** The new item is there. */
  made: boolean
}

interface Planned {
  command: Command
  plan?: Plan
  id?: string
  own?: string
  /** The item it is about. A new one has none yet. */
  item?: string
  /** Why there is nothing to do. */
  message?: string
}

/** Splits a line as a shell does, without variables and the like: words, 'quotes', "quotes" and \ before a character. */
export function split(line: string): string[] {
  const words: string[] = []
  let word: string | undefined
  let quote = ''
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!
    if (quote === "'" ? c !== "'" : quote && c !== '"' && c !== '\\') word += c
    else if (quote && c === quote) quote = ''
    else if (c === '\\') {
      if (!quote && /(^|[=@])[a-z]:$/i.test(word ?? '')) throw new CliError('put a Windows path in quotes, because \\ has a meaning of its own outside them.')
      const next = line[++i]
      if (next === undefined) throw new CliError('it ends with \\. A command goes on one line.')
      word = (word ?? '') + (quote && !'"\\$`'.includes(next) ? `\\${next}` : next)
    } else if (c === "'" || c === '"') {
      quote = c
      word ??= ''
    } else if (c === ' ' || c === '\t') {
      if (word !== undefined) words.push(word)
      word = undefined
    } else word = (word ?? '') + c
  }
  if (quote) throw new CliError(`a ${quote} is not closed. For text with line breaks, write the line as a JSON list of words, or take the value from a file with alias=@file.`)
  if (word !== undefined) words.push(word)
  return words
}

function wordsOf(line: string): string[] {
  if (!line.startsWith('[')) return split(line)
  let words: unknown
  try {
    words = JSON.parse(line)
  } catch (error) {
    throw new CliError(`it is not valid JSON: ${(error as Error).message}`)
  }
  if (!Array.isArray(words) || !words.every((w) => typeof w === 'string')) throw new CliError('a JSON line is a list of texts, such as ["publish", "<id>"].')
  return words
}

/** Reads a batch from a file, from stdin, or from the argument itself. Text is saved, so the next command can name a file and need not repeat it. */
export function readLines(source: string, from: number): { file: string; lines: Line[] } {
  const isText = /^\s*\[|\s/.test(source) && !existsSync(source)
  if (isText && !source.includes('\n') && /\.\w{1,5}$/.test(source) && !['umb', ...inBatch].includes(source.trim().split(/\s/)[0]!)) throw new CliError(`There is no file "${source}".`)
  const text = (isText ? source : readInput(source)).replace(/^\uFEFF/, '')
  // Older PowerShell writes UTF-16 with ">".
  if (text.includes('\0')) throw new CliError(`"${source}" is not UTF-8 text. Save it as UTF-8.`)
  const lines = text.split(/\r?\n/)
  const found: Line[] = []
  for (const [i, text] of lines.entries()) {
    const number = i + 1
    const line = text.replace(/^[ \t]+|[ \t]+$/g, '')
    if (number < from || !line || line.startsWith('#')) continue
    try {
      const words = wordsOf(line)
      if (words[0] === 'umb') words.shift()
      if (words.some((w, i) => /(^|=)@-$/.test(w) || w === '--body=-' || (w === '-' && words[i - 1] === '--body'))) throw new CliError('@- and --body - read stdin, which a batch cannot do. Take it from a file with @file.')
      found.push({ number, words })
    } catch (error) {
      throw error instanceof CliError ? new CliError(`Line ${number}: ${error.message}`) : error
    }
  }
  if (!found.length) throw new CliError(from > 1 ? `There is nothing to do from line ${from} on.` : 'There is nothing in the batch. Write one change on each line, such as: publish <id>')
  return { file: isText || source === '-' ? saveOutput(text, 'batch.txt') : source, lines: found }
}

const itemOf = (plan: Plan) => plan.item ?? /\/v1\/[a-z-]+\/([0-9a-f-]{36})(?=\/|$)/i.exec(plan.path)?.[1]?.toLowerCase()
const isCopy = (plan: Plan) => plan.path.endsWith('/copy')

/** Each plan is made from the site as it is now, so a second change to an item would not know about the first. */
function assertApart(planned: Planned[]) {
  const seen = new Map<string, Planned>()
  for (const p of planned) {
    const { plan } = p
    const item = p.item?.toLowerCase()
    if (!item) continue
    const first = seen.get(item)
    // "publish" after "set" has nothing to do yet, so a line without a plan counts too.
    if (first && (first.plan || plan) && !(first.plan && plan && isCopy(first.plan) && isCopy(plan))) {
      throw new CliError(`Lines ${first.command.number} and ${p.command.number} are both about ${item}. Put them in one line, such as "set <id> a=1 b=2 --publish", or in two batches.`)
    }
    if (!first?.plan) seen.set(item, p)
  }
}

const guids = (value: unknown) => [...(JSON.stringify(value) ?? '').toLowerCase().matchAll(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g)].map(([id]) => id)

/** A plan says what taking an item away does to the site as it is. That is not true anymore when another line works below it, or points at it. */
async function assertStays(client: Client, planned: Planned[]) {
  const takes = (p: Planned) => /\/(move-to-recycle-bin|unpublish)$/.exec(p.plan?.path ?? '')?.[1]
  const gone = new Map(planned.filter(takes).map((p) => [p.item!.toLowerCase(), p]))
  if (!gone.size) return
  const above = async (id: string) => {
    const lists = await each(['document', 'media'], (kind) => client.request('GET', `${managementApi}/tree/${kind}/ancestors`, { query: { descendantId: id }, tolerate: [400, 403, 404] }))
    return lists.flatMap((l) => (l.status === 200 ? l.data.map((a: any) => a.id as string) : [])).filter((a) => a !== id)
  }
  await each(planned, async (p) => {
    const item = p.item?.toLowerCase()
    const uses = takes(p) ? [] : [...new Set((p.plan?.uses ?? guids(p.plan?.options?.json)).map((id) => id.toLowerCase()))].filter((id) => id !== item)
    const known = [...(item && /^[0-9a-f-]{36}$/.test(item) ? [item] : []), ...uses]
    for (const id of [...uses, ...(await each(known, above)).flat()]) {
      const other = gone.get(id)
      if (!other || other === p) continue
      // The page first and then what it was below is fine.
      if (takes(p) && (other.command.number > p.command.number || takes(other) === 'unpublish')) continue
      const [first, second] = [p, other].map((l) => l.command.number).sort((a, b) => a - b)
      throw new CliError(`Lines ${first} and ${second} do not go together: line ${other.command.number} takes ${id} away, and line ${p.command.number} works below it or points at it. Put them in two batches.`)
    }
  })
}

async function planAll(client: Client, commands: Command[], options: WriteOptions): Promise<Planned[]> {
  const failed: { number: number; error: CliError }[] = []
  client.paths = new Map()
  client.memory = { replies: new Map() }
  const planned = await each(commands, async (command): Promise<Planned> => {
    const result: Planned = { command }
    try {
      await command.run({
        noInput: options.noInput,
        decide: (plan, { id, own }) => {
          Object.assign(result, { plan, id, own, item: itemOf(plan) })
          return false
        },
        result: ({ message, id }) => Object.assign(result, { message, item: id }),
      })
      if (!result.plan && !result.message) throw new CliError('it changes nothing, and a batch is for changes.')
    } catch (error) {
      if (!(error instanceof CliError) || error.exitCode === Exit.network || error.exitCode === Exit.auth) throw error
      failed.push({ number: command.number, error })
    }
    return result
  })
  if (failed.length) {
    failed.sort((a, b) => a.number - b.number)
    const next = [...new Set(failed.flatMap((f) => f.error.next ?? []))].slice(0, 5)
    const access = failed.find((f) => f.error.exitCode === Exit.access)?.error
    throw new CliError(
      [`${failed.length} of ${commands.length} lines cannot run, so nothing is changed.`, ...failed.map((f) => `Line ${f.number}: ${f.error.message}`)].join('\n'),
      access?.exitCode ?? failed[0]!.error.exitCode,
      { ...(next.length ? { next } : {}), askPerson: access?.askPerson, data: { applied: false } },
    )
  }
  assertApart(planned)
  await assertStays(client, planned)
  return planned
}

/** As many as an agent's shell shows, and how many are left out. */
function fitting<T>(list: T[]): { shown: T[]; left: number } {
  let size = 0
  const shown = list.filter((v) => (size += JSON.stringify(v).length + 1) < limit - 2000)
  return { shown, left: list.length - shown.length }
}

const changes = (n: number) => (n === 1 ? '1 change' : `${n} changes`)

/** Never left out of a long plan: what takes something away, and what only the person who wrote the line can judge. */
const isSerious = ({ command, plan }: Planned) => plan !== undefined && (plan.method === 'DELETE' || /\/(move-to-recycle-bin|unpublish)$/.test(plan.path) || command.words[0] === 'api')

function show(client: Client, planned: Planned[], id: string, ask: boolean, batchFile: string, options: WriteOptions & { from?: number }) {
  const work = planned.filter((p) => p.plan)
  const { name, origin } = client.site
  const attention = planned.filter((p) => isSerious(p) || p.plan?.warnings?.length)
  if (options.json) {
    const result = {
      applied: false,
      plan: id,
      batch: batchFile,
      ...(options.from ? { from: options.from } : {}),
      title: changes(work.length),
      site: name,
      address: origin,
      changes: planned.map(({ command, plan, message }) => ({ line: command.number, ...(plan ? { title: plan.title, method: plan.method, path: plan.path, details: plan.details ?? [] } : { message }) })),
    }
    const text = JSON.stringify(result)
    if (text.length <= limit) return console.log(text)
    const { shown, left } = fitting(attention.map((p) => ({ line: p.command.number, title: p.plan!.title, ...(p.plan!.warnings?.length ? { warnings: p.plan!.warnings } : {}), ...(isSerious(p) ? { details: p.plan!.details?.slice(0, 10) } : {}) })))
    return console.log(JSON.stringify({ ...result, changes: work.length, lookAt: shown, ...(left ? { notShown: left } : {}), file: saveOutput(text, 'plan.json') }))
  }
  const head = [bold(changes(work.length)), `on ${name} (${origin})`, '']
  const title = ({ command, plan, message }: Planned) => `${dim(`Line ${command.number}`)}  ${plan ? bold(clean(plan.title)) : dim(clean(message!))}`
  const text = [...head, ...planned.flatMap((p) => [title(p), ...(p.plan?.details ?? []).map((line) => diffLine(clean(line))), ''])].join('\n')
  if (ask) return page(text)
  if (text.length <= limit) return console.log(text)
  // Too much for an agent's shell. The titles say what happens, and the file has all of it.
  const file = saveOutput(text, 'plan.txt')
  const under = (p: Planned) => [title(p), ...(p.plan?.warnings ?? (isSerious(p) ? (p.plan!.details ?? []).slice(0, 10) : [])).map((line) => `  ${clean(line)}`)].join('\n')
  const all = planned.map((p) => (attention.includes(p) ? under(p) : title(p)))
  if (all.join('\n').length <= limit) return console.log([...head, ...all, '', `The plan is long, so the values it changes are in ${file}`, ''].join('\n'))
  const { shown, left } = fitting(attention.map(under))
  console.log([...head, ...shown, '', `The plan is very long. ${shown.length ? `Above ${left ? 'is a part' : 'are the lines'} that ${left ? 'takes something away or has a warning' : 'take something away or have a warning'}. ` : ''}All ${planned.length} lines are in ${file}`, ''].join('\n'))
}

/** Lines as a batch with each on its own number. */
const numbered = (lines: Line[]) => Array.from({ length: lines.at(-1)!.number }, (_, i) => JSON.stringify(lines.find((l) => l.number === i + 1)?.words) ?? '').join('\n')

/** `umb batch`: many changes with one plan. */
export async function batch(client: Client, source: string, commands: Command[], options: WriteOptions & { site?: string; from?: number; goOn?: boolean }) {
  const planned = await planAll(client, commands, options)
  const work = planned.filter((p) => p.plan)
  if (!work.length) return say(options, 'Nothing to change: every line has its result already.', { applied: false })
  const commandFor = (source: string, from?: number) => `umb batch ${/[^\w./\\:~-]/.test(source) ? `"${source}"` : source}${options.site ? ` --site ${options.site}` : ''}${from ? ` --from ${from}` : ''}${options.goOn ? ' --continue-on-error' : ''}`
  const id = createHash('sha256').update(JSON.stringify(work.map((p) => p.id))).digest('hex').slice(0, 8)
  if (options.plan !== undefined && options.plan !== id) {
    throw new PlanChanged(`The plan is now ${id}, not ${options.plan}. The content or the batch is not the same as in that plan. Run it without --plan and look again.`)
  }
  if (!options.yes) {
    const ask = !options.json && !options.noInput && process.stdout.isTTY && !isAgent() ? keyboard() : undefined
    show(client, planned, id, ask !== undefined, source, options)
    if (options.json) return
    if (!ask) return console.log(`Nothing is changed yet. To do it: ${commandFor(source, options.from)} --plan ${id}`)
    if (!(await confirm(work.length === 1 ? 'Do it?' : `Do all ${work.length}?`, ask))) return console.log(dim('Nothing is changed.'))
  }

  // From here on everything is read again. Only what types look like is not, when the batch changes none.
  const { replies } = client.memory!
  client.memory = commands.every((c) => c.onlyContent) ? { replies, keep: (path) => /\/v1\/((document|media|data)-type|language|server)(\/|$)/.test(path) } : undefined
  pipe.goOn = true
  const results: { line: number; [more: string]: unknown }[] = []
  /** The end of a run that went on after a failure, with a batch of only the lines that are not done. */
  const unfinished = (left: Command[]) => {
    const again = [...failures.filter((f) => !f.made).map((f) => f.command), ...left]
    // The lines that are done can have changed the address of a page, so these have ids.
    const file = again.length ? saveOutput(numbered(again.map((c) => ({ number: c.number, words: withIds(client, c.words, c.culture) }))), 'batch.txt') : undefined
    const list = failures.map((f) => ({ line: f.command.number, title: f.title, message: f.error.message, ...(f.partly ? { partly: true } : {}), ...(f.made ? { made: true } : {}) }))
    const { shown, left: hidden } = fitting(list)
    const data = { applied: results.length > 0 || failures.some((f) => f.partly), results, failures: list, left: left.length, ...(file ? { batch: file } : {}) }
    const text = JSON.stringify(data)
    const last = failures.at(-1)!
    return new CliError(
      [
        `${failures.length} of ${changes(work.length)} failed${left.length ? `, and it stopped at line ${last.command.number}, because the others would fail too` : ''}.`,
        ...(options.json
          ? []
          : [
              ...shown.flatMap((f) => [`Line ${f.line}: ${f.title}`, ...f.message.split('\n').map((l) => `  ${l}`), ...(f.made ? ['  It is made already, so it is not in the lines to try again.'] : f.partly ? ['  A part of it may be done already.'] : [])]),
              ...(hidden ? [`The other ${hidden} are in ${saveOutput(text, 'results.json')}`] : []),
              `${results.length === 1 ? '1 change is' : `${results.length} changes are`} done${left.length ? `, and ${left.length === 1 ? '1 is' : `${left.length} are`} left` : ''}.`,
              ...(file ? [`To try ${left.length ? 'what is not done' : again.length === 1 ? 'that line' : 'those lines'} again: ${commandFor(file)}`] : []),
            ]),
      ].join('\n'),
      (left.length ? last : failures[0]!).error.exitCode,
      { data: text.length <= limit ? data : { applied: data.applied, done: results.length, failed: failures.length, left: left.length, ...(file ? { batch: file } : {}), file: saveOutput(text, 'results.json') } },
    )
  }
  const failures: Failure[] = []
  for (const [i, { command: line, own, plan }] of work.entries()) {
    let started = false
    let sent = false
    let result: Result | undefined
    try {
      await line.run({
        noInput: true,
        decide: (next, now) => {
          if (now.own !== own) throw new PlanChanged('Its content changed after the plan was made.')
          // Lines before this one can only have made this less, so what is new is from somebody else.
          const more = plan!.along && next.along && (next.along.total > plan!.along.total || next.along.ids.some((id) => !plan!.along!.ids.includes(id)))
          if (more) throw new PlanChanged('Somebody added something below it, or a link to it, after the plan was made.')
          return (started = true)
        },
        result: (r) => (result = r),
        sent: () => (sent = true),
      })
      // Somebody else can have made the same change in the meantime.
      if (!started && !result) throw new PlanChanged('Its content changed after the plan was made.')
    } catch (error) {
      if (!(error instanceof CliError)) throw error
      const left = work.length - i - 1
      // Doing it again would make a second one.
      const made = sent && plan!.method === 'POST' && line.words[0] !== 'rollback'
      if (options.goOn) {
        failures.push({ command: line, title: plan!.title, error, partly: sent || (started && error.exitCode === Exit.network), made })
        // Without the site or a sign-in the other lines fail too.
        if (left && (error.exitCode === Exit.network || error.exitCode === Exit.auth)) throw unfinished(work.slice(i + 1).map((p) => p.command))
        if (!options.json) console.log(`${dim(`${i + 1}/${work.length}`)} Line ${line.number} failed.`)
        continue
      }
      const next = work[i + 1]?.command.number
      // The lines that are done can have changed the address of a page, so the rest goes on with ids.
      const rest = commands.filter((c) => c.number >= line.number).map((c) => ({ number: c.number, before: c.words, after: withIds(client, c.words, c.culture) }))
      const moved = (i > 0 || started) && rest.some((r) => r.before.join('\n') !== r.after.join('\n'))
      const file = moved ? saveOutput(numbered(rest.map((r) => ({ number: r.number, words: r.after }))), 'batch.txt') : source
      const again = commandFor(file, line.number)
      throw new CliError(
        [
          `Line ${line.number} failed: ${plan!.title}`,
          ...error.message.split('\n'),
          `${i === 1 ? '1 change is' : `${i} changes are`} done, and ${left === 1 ? '1 is' : `${left} are`} left.`,
          made ? `It is made already, so do not run this line again.${next ? ` To go on after it: ${commandFor(file, next)}` : ''}` : started ? `Look at this one first, because a part of it can be done. To do it again and go on: ${again}${next ? `. To go on after it: ${commandFor(file, next)}` : ''}` : `To go on from there: ${again}`,
          ...(moved ? ['That file has ids for the paths, because the changes that are done can lead a path elsewhere.'] : []),
        ].join('\n'),
        error.exitCode,
        { data: { applied: i > 0, ...(started ? { partly: true } : {}), results, failed: line.number, left, batch: file } },
      )
    }
    const { message, ...more } = result ?? { message: 'Done.' }
    results.push({ line: line.number, ...more, message })
    if (!options.json) console.log(`${dim(`${i + 1}/${work.length}`)} ${message.split('\n').map(clean).join('\n     ')}`)
  }
  if (failures.length) throw unfinished([])
  if (options.json) {
    const text = JSON.stringify({ applied: true, results })
    console.log(text.length <= limit ? text : JSON.stringify({ applied: true, changes: results.length, file: saveOutput(text, 'results.json') }))
  }
  else console.log(`${changes(work.length)} done.`)
}
