/**
 * terminal-text.ts -- fold ANSI/control bytes from the remote PTY into plain lines.
 * Pure and dependency-free so the unit suite can import it without React.
 */
const ESC = String.fromCharCode(27)
const BEL = String.fromCharCode(7)

/** Fold ANSI/control bytes into plain lines. Exported for the unit suite. */
export function plainTerminalText(raw: string): string {
  if (typeof raw !== 'string' || raw === '') return ''
  let text = raw
  // OSC: ESC ] ... BEL or ESC \
  text = text.replace(new RegExp(ESC + '\\][^' + BEL + ESC + ']*(?:' + BEL + '|' + ESC + '\\\\)', 'g'), '')
  // CSI: ESC [ params intermediates final
  text = text.replace(new RegExp(ESC + '\\[[0-9;?]*[ -/]*[@-~]', 'g'), '')
  // other two-byte escapes
  text = text.replace(new RegExp(ESC + '[@-Z\\\\-_]', 'g'), '')
  text = text.split('\r\n').join('\n')
  const out: string[] = []
  for (const rawLine of text.split('\n')) {
    let line = rawLine
    const lastCr = line.lastIndexOf('\r')
    if (lastCr >= 0) line = line.slice(lastCr + 1)
    let folded = ''
    for (const ch of line) {
      if (ch === '\b') { folded = folded.slice(0, -1); continue }
      if (ch === '\t') { folded += '        '.slice(0, 8 - (folded.length % 8)); continue }
      const code = ch.charCodeAt(0)
      if (code < 32 || code === 127) continue
      folded += ch
    }
    out.push(folded)
  }
  return out.join('\n')
}
