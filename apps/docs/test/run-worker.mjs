// Stands in for the page: runs one command in the built worker, answers its question and prints what it wrote.
const send = process.send.bind(process)
const { argv, answer, columns } = JSON.parse(process.argv[2])
let listener
let output = ''
const event = (data) => listener({ data })
globalThis.self = {
  addEventListener: (_type, added) => (listener = added),
  close: () => undefined,
  postMessage(message) {
    if (message.type === 'write') output += message.data
    if (message.type === 'ask') setTimeout(() => event({ type: 'input', data: answer }))
    // The browser never ends by itself, so press q once it has drawn.
    if (message.type === 'raw' && message.on) setTimeout(() => event({ type: 'input', data: 'q' }), 1500)
    if (message.type === 'exit') send(output)
  },
}
// Node's own Response needs the whole Buffer, which the demo's small one leaves out.
const { Buffer } = globalThis
await import(new URL('../public/demo/worker.js', import.meta.url))
Object.setPrototypeOf(globalThis.Buffer, Buffer)
event({ type: 'run', argv, files: {}, state: { entities: {}, delivery: {} }, columns, rows: 30 })
