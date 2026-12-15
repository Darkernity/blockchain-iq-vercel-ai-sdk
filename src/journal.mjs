import { mkdirSync, readFileSync, openSync, writeFileSync, fsyncSync, closeSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { createHash } from 'node:crypto'
import { check, Stop } from './policy.mjs'

export function intentOK(name) {
  check(typeof name === 'string' && /^[a-zA-Z0-9][-_a-zA-Z0-9]{2,47}$/.test(name), 'INTENT_REQUIRED')
}
function persist(path, record) {
  const fd = openSync(path, 'wx', 0o600)
  try { writeFileSync(fd, JSON.stringify(record)); fsyncSync(fd) } finally { closeSync(fd) }
  const dir = openSync(join(path, '..'), 'r')
  try { fsyncSync(dir) } finally { closeSync(dir) }
}

// An immutable reservation plus one immutable outcome. A crash in between leaves a permanent hold.
export function journal(name, dir = join(homedir(), '.right-call', 'v1')) {
  intentOK(name)
  const file = join(dir, createHash('sha256').update(name).digest('hex'))
  function read(suffix) {
    try {
      const path = file + suffix
      check(lstatSync(path).isFile(), 'UNSAFE_RECEIPT')
      return JSON.parse(readFileSync(path, 'utf8'))
    } catch (err) {
      if (err.code === 'ENOENT') return null
      throw new Stop('DAMAGED_RECEIPT_RECONCILE_ONLY')
    }
  }
  return {
    read: () => read('.result') || read('.hold'),
    hold(record) {
      mkdirSync(dir, {recursive: true, mode: 0o700})
      check(lstatSync(dir).isDirectory(), 'UNSAFE_JOURNAL')
      try { persist(file + '.hold', record) } catch (err) {
        throw new Stop(err.code === 'EEXIST' ? 'RECONCILE_ONLY' : 'JOURNAL_UNAVAILABLE')
      }
    },
    finish(record) {
      check(read('.hold'), 'NOT_RESERVED')
      persist(file + '.result', record)
    }
  }
}
