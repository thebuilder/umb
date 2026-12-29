/** What a person can type or pick for a property, and how Umbraco stores it. */
export type Editor =
  | { type: 'text'; lines: boolean; hint: string; toText: (value: unknown) => string; /** The value, or what is wrong with the text. */ read: (text: string) => { value: unknown } | { wrong: string } }
  | { type: 'choice'; several: boolean; options: { label: string; value: unknown }[]; chosen: (value: unknown) => number[]; read: (chosen: number[]) => unknown }

interface DataType {
  editorAlias: string
  values?: { alias: string; value: unknown }[]
}

const two = (n: number) => String(n).padStart(2, '0')

/** A date, a time or both, as "2027-06-23 20:00:00". Undefined when there is no such moment. */
export function readMoment(text: string, parts: 'date' | 'time' | 'both'): { date: string; time: string } | undefined {
  const match = /^(?:(\d{4})-(\d{1,2})-(\d{1,2}))?(?:(?:^|[ T])(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(text.trim())
  if (!match || (parts !== 'time') !== (match[1] !== undefined) || (parts === 'date' && match[4]) || (parts === 'time' && !match[4])) return undefined
  const [year, month, day, hour, minute, second] = match.slice(1).map((m) => Number(m ?? 0)) as [number, number, number, number, number, number]
  if (hour > 23 || minute > 59 || second > 59) return undefined
  const time = `${two(hour)}:${two(minute)}:${two(second)}`
  if (parts === 'time') return { date: '', time }
  // The 31st of June becomes the 1st of July, so compare.
  const day0 = new Date(Date.UTC(year, month - 1, day))
  if (day0.getUTCMonth() !== month - 1 || day0.getUTCDate() !== day) return undefined
  return { date: `${String(year).padStart(4, '0')}-${two(month)}-${two(day)}`, time }
}

const nothing = (text: string) => !text.trim()

const plain = (lines: boolean): Editor => ({
  type: 'text',
  lines,
  hint: '',
  toText: (value) => String(value ?? '').replace(/\r\n?/g, '\n'),
  read: (text) => ({ value: text }),
})

const number = (whole: boolean): Editor => ({
  type: 'text',
  lines: false,
  hint: whole ? 'A whole number' : 'A number',
  toText: (value) => String(value ?? ''),
  read: (text) => {
    if (nothing(text)) return { value: null }
    const typed = text.trim().replace(',', '.')
    if (!(whole ? /^-?\d+$/ : /^-?\d+(\.\d+)?$/).test(typed)) return { wrong: whole ? 'That is not a whole number.' : 'That is not a number.' }
    return { value: Number(typed) }
  },
})

const moments = { date: 'A date, such as 2027-06-23', time: 'A time, such as 20:30', both: 'A date and a time, such as 2027-06-23 20:30' }

const moment = (parts: keyof typeof moments, toText: (value: any) => string, store: (date: string, time: string) => unknown): Editor => ({
  type: 'text',
  lines: false,
  hint: moments[parts],
  toText: (value) => (value ? toText(value) : ''),
  read: (text) => {
    if (nothing(text)) return { value: null }
    const read = readMoment(text, parts)
    return read ? { value: store(read.date, read.time) } : { wrong: `${moments[parts]}.` }
  },
})

/** The options of a list, with an empty one first when only one can be picked. */
function choice(items: string[], several: boolean, list: boolean): Editor {
  const options = [...(several ? [] : [{ label: 'Nothing', value: null as unknown }]), ...items.map((item) => ({ label: item, value: item as unknown }))]
  return {
    type: 'choice',
    several,
    options,
    chosen: (value) => {
      const values = [value].flat().filter((v) => v !== null && v !== undefined && v !== '')
      const at = options.flatMap((o, i) => (o.value !== null && values.includes(o.value) ? [i] : []))
      return at.length || several ? at : [0]
    },
    read: (chosen) => {
      const picked = chosen.map((i) => options[i]!.value).filter((v) => v !== null)
      return list ? picked : (picked[0] ?? null)
    },
  }
}

const yesNo: Editor = {
  type: 'choice',
  several: false,
  options: [{ label: 'Yes', value: true }, { label: 'No', value: false }],
  chosen: (value) => [value === true ? 0 : 1],
  read: ([at]) => at === 0,
}

/** How to edit a data type here. Undefined for one that needs an editor of its own, such as blocks and pickers. */
export function editorFor({ editorAlias, values = [] }: DataType): Editor | undefined {
  const config = Object.fromEntries(values.map((v) => [v.alias, v.value]))
  const items = (Array.isArray(config.items) ? config.items : []).map((i: any) => String(typeof i === 'object' && i ? (i.value ?? i.name) : i))
  switch (editorAlias) {
    case 'Umbraco.TextBox':
    case 'Umbraco.EmailAddress':
      return plain(false)
    case 'Umbraco.TextArea':
      return plain(true)
    case 'Umbraco.Integer':
      return number(true)
    case 'Umbraco.Decimal':
      return number(false)
    case 'Umbraco.TrueFalse':
      return yesNo
    case 'Umbraco.DropDown.Flexible':
      return choice(items, config.multiple === true, true)
    case 'Umbraco.DropDown.Single':
    case 'Umbraco.RadioButtonList':
      return choice(items, false, false)
    case 'Umbraco.CheckBoxList':
      return choice(items, true, true)
    case 'Umbraco.DateTime': {
      const parts = typeof config.format === 'string' && !/h/i.test(config.format) ? 'date' : 'both'
      return moment(parts, (value: string) => value.replace('T', ' ').slice(0, parts === 'date' ? 10 : 19), (date, time) => `${date} ${time}`)
    }
    // These keep the moment in an object. The one with a time zone needs the offset of that zone, so it is not here.
    case 'Umbraco.DateOnly':
      return moment('date', (value) => String(value.date ?? ''), (date) => ({ date, timeZone: null }))
    case 'Umbraco.TimeOnly':
      return moment('time', (value) => String(value.date ?? ''), (_, time) => ({ date: time, timeZone: null }))
    case 'Umbraco.DateTimeUnspecified':
      return moment('both', (value) => String(value.date ?? '').replace('T', ' ').slice(0, 19), (date, time) => ({ date: `${date}T${time}`, timeZone: null }))
    default:
      return undefined
  }
}
