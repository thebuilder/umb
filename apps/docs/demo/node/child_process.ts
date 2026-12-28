// There is no other program to start: no pager, no clipboard command and no browser to open.
export const spawnSync = () => ({ status: null, error: new Error('ENOENT') })
export const spawn = () => ({ on: (event: string, listener: () => void) => void (event === 'error' && setTimeout(listener)), unref: () => undefined })
