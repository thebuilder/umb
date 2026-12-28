import { FitAddon } from '@xterm/addon-fit'
import { Terminal } from '@xterm/xterm'
import { LineEditor, split } from './line.ts'
import type { Machine, ToPage, ToWorker } from './node/process.ts'
import { theme } from './theme.ts'

const prompt = '\x1b[38;5;141m$\x1b[39m '
/** Leaves the full screen, the mouse and pasting as a stopped program should have done. */
const restore = '\x1b[?1049l\x1b[?25h\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?2004l\x1b[?2026l\x1b[<u\x1b[0m'
const help = `This runs umb and umb browse on a small sample site. Try:

  umb schema article
  umb get /articles/harbour-mornings
  umb set /articles/harbour-mornings title="Evenings"
  umb delivery /articles/harbour-mornings
  umb browse

"umb help" lists every command, and "clear" empties the screen.`

function start(demo: HTMLElement) {
  const screen = demo.querySelector<HTMLElement>('[data-screen]')!
  const font = getComputedStyle(screen)
  const terminal = new Terminal({ allowProposedApi: true, convertEol: true, cursorBlink: false, fontFamily: font.fontFamily, fontSize: Number.parseFloat(font.fontSize), screenReaderMode: true, scrollback: 2000, theme })
  const fit = new FitAddon()
  terminal.loadAddon(fit)

  const url = new URL('worker.js', import.meta.url)
  const prepare = () => new Worker(url, { type: 'module' })
  let next = prepare()
  let running: Worker | undefined
  let raw = false
  let kept: Pick<Machine, 'files' | 'state'> = { files: {}, state: { entities: {}, delivery: {} } }
  const history: string[] = []
  let place = 0
  let editor: LineEditor
  let queue: string[] = []
  /** Typed while a command was busy. It goes to its next question or to the prompt, as in any terminal. */
  let ahead = ''

  const mode = (value: 'prompt' | 'question' | 'browse' | 'busy') => (demo.dataset.mode = value)
  const ask = () => {
    running = undefined
    raw = false
    mode('prompt')
    place = history.length
    editor = new LineEditor(prompt, (data) => terminal.write(data), () => terminal.cols)
    editor.draw()
    const command = queue.shift()
    if (command) type(command)
    else flush()
  }
  const flush = () => {
    const typed = ahead
    ahead = ''
    if (typed) send(typed)
  }
  const type = (command: string) => {
    editor.set(command)
    send('\r')
  }

  function run(line: string) {
    if (line.trim() && history.at(-1) !== line) history.push(line)
    let [name, ...args] = split(line)
    if (name === 'npx' && /^@thebuilder\/umbraco-(cli|browse)$/.test(args[0] ?? '')) {
      if (args.shift()!.endsWith('browse')) args.unshift('browse')
      name = 'umb'
    }
    if (name === 'umb-browse') [name, args] = ['umb', ['browse', ...args]]
    if (!name) return ask()
    if (name === 'clear') {
      terminal.write('\x1b[H\x1b[2J\x1b[3J')
      return ask()
    }
    const say = (text: string) => {
      terminal.write(`${text}\n`)
      ask()
    }
    if (name === 'help') return say(help)
    if (name !== 'umb') return say(`${name.replace(/[\x00-\x1f\x7f]/g, '')}: not found. Only umb runs here, see "help".`)
    if (args.some((a) => /^(\||>|>>|&&|;|<)$/.test(a))) return say('Run one command at a time here, without pipes.')
    // Nobody should type a real secret into a web page.
    if (args[0] === 'login' && !args.includes('--help') && !args.includes('-h')) return say('This site is signed in already. On your own computer, "umb login" asks for the address and the API user.')

    const worker = next
    running = worker
    mode('busy')
    worker.onmessage = ({ data }: MessageEvent<ToPage>) => {
      if (running !== worker) return
      if (data.type === 'write') terminal.write(data.data)
      else if (data.type === 'raw') {
        raw = data.on
        mode(raw && args[0] === 'browse' ? 'browse' : 'busy')
      } else if (data.type === 'ask') {
        mode('question')
        flush()
      }
      else if (data.type === 'state') kept.state = data.state
      else {
        kept.files = data.files
        ask()
      }
    }
    worker.onerror = () => {
      if (running === worker) stop('This command failed to load. Reload the page to try again.\n')
    }
    post({ type: 'run', argv: args, ...kept, columns: terminal.cols, rows: terminal.rows })
    next = prepare()
  }

  const post = (message: ToWorker) => running?.postMessage(message)
  function stop(message: string) {
    running?.terminate()
    ahead = ''
    terminal.write(`${restore}${message}`)
    ask()
  }

  function send(data: string) {
    if (running) {
      if (data === '\x03' && !raw) return stop('^C\n')
      if (!raw && demo.dataset.mode !== 'question') return void (ahead += data)
      // One answer ends the question. The rest is for what comes after it.
      const end = raw ? -1 : data.search(/[\r\n]/)
      if (end >= 0) {
        mode('busy')
        ahead = data.slice(end + 1)
      }
      return post({ type: 'input', data: end < 0 ? data : data.slice(0, end + 1) })
    }
    if (data === '\x03') {
      terminal.write('^C\n')
      return ask()
    }
    if (data === '\x0c') {
      terminal.write('\x1b[H\x1b[2J\x1b[3J')
      return editor.draw()
    }
    if (data === '\x1b[A' || data === '\x1b[B') {
      place = Math.min(history.length, Math.max(0, place + (data === '\x1b[A' ? -1 : 1)))
      return editor.set(history[place] ?? '')
    }
    const done = editor.input(data)
    if (!done) return
    ahead = done.rest
    run(done.line)
  }

  // What the static page showed is drawn again, now for real.
  queue = JSON.parse(demo.dataset.start!)
  screen.replaceChildren()
  terminal.open(screen)
  fit.fit()
  terminal.onData(send)
  // Tab leaves the terminal, so nobody using the keyboard is stuck in it.
  terminal.attachCustomKeyEventHandler((event) => event.key !== 'Tab' && !(event.metaKey && event.key !== 'v' && event.key !== 'c'))
  // Scrolling the page must not stop at the terminal, until somebody uses it.
  terminal.attachCustomWheelEventHandler(() => screen.contains(document.activeElement))
  terminal.parser.registerOscHandler(52, (data) => {
    const text = data.split(';')[1]
    if (text && text !== '?') navigator.clipboard?.writeText(new TextDecoder().decode(Uint8Array.from(atob(text), (c) => c.charCodeAt(0)))).catch(() => undefined)
    return true
  })
  terminal.onResize(({ cols, rows }) => post({ type: 'resize', columns: cols, rows }))
  new ResizeObserver(() => fit.fit()).observe(screen)

  const touch = matchMedia('(pointer: coarse)')
  for (const button of demo.querySelectorAll<HTMLButtonElement>('[data-run]')) {
    button.disabled = false
    button.addEventListener('click', () => {
      queue = []
      if (running) stop(raw ? '' : '\n')
      type(button.dataset.run!)
      // On a phone the keyboard would cover what was asked for.
      if (!touch.matches) terminal.focus()
    })
  }
  const keys: Record<string, string> = { up: '\x1b[A', down: '\x1b[B', right: '\x1b[C', left: '\x1b[D', enter: '\r' }
  for (const button of demo.querySelectorAll<HTMLButtonElement>('[data-key]')) {
    button.addEventListener('click', () => {
      const key = button.dataset.key!
      send(keys[key] ?? key)
      if (button.dataset.key === 's') terminal.focus()
    })
  }
  ask()
}

/** A terminal starts when it is about to be seen, because each one loads umb. */
const near = new IntersectionObserver(
  (entries) => {
    for (const { isIntersecting, target } of entries) {
      if (!isIntersecting) continue
      near.unobserve(target)
      // The fonts decide how wide a column is.
      document.fonts.ready.then(() => start(target as HTMLElement))
    }
  },
  { rootMargin: '300px' },
)
for (const demo of document.querySelectorAll('[data-umb-demo]')) near.observe(demo)
