// Writes the command reference from the CLI's own help: node scripts/generate-reference.mjs
import { writeFileSync } from 'node:fs'
import { help } from '../../../packages/cli/src/help.ts'
import { fit } from '../../../packages/cli/src/style.ts'

// The characters that fit in a code block on a wide screen.
const width = 88

const groups = {
  'Look around': ['status', 'schema', 'find', 'tree', 'get', 'history', 'browse', 'open'],
  'Change content': ['set', 'create', 'block', 'type', 'publish', 'unpublish', 'move', 'copy', 'rollback', 'trash', 'upload', 'batch'],
  'Everything else': ['delivery', 'api'],
  'Set up': ['login', 'use', 'access', 'logout', 'doctor', 'skill'],
}
export const reference = () => {
  const parts = [`---
title: Commands
description: Every umb command for Umbraco, with its options.
seo:
  image: /og/commands.png
---

This is what \`umb help <command>\` prints. Every command also takes \`--site <name or address>\`.
`]
  for (const [group, commands] of Object.entries(groups)) {
    parts.push(`## ${group}\n`)
    for (const command of commands) {
      const text = help(command)
      const own = text !== help()
      // status and logout have one line in the overview and no options.
      const line = new RegExp(`^  ${command} +(.+)$`, 'm').exec(help())?.[1]
      parts.push(`### ${command}\n\n\`\`\`umb title="umb help ${command}"\n${own ? fit(text, width) : `umb ${command}\n\n${line[0].toUpperCase()}${line.slice(1)}.`}\n\`\`\`\n`)
    }
  }
  return parts.join('\n')
}

if (import.meta.main) writeFileSync(new URL('../content/(reference)/commands.md', import.meta.url), reference())
