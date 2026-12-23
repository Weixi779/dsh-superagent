import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { z } from 'zod'
import { expect, it, vi } from 'vitest'
import { inspectTool } from '../src/app/tools/inspect.ts'
import { Commands } from '../src/infra/commands.ts'
import { readGithub } from '../src/sources/github-read.ts'
import { testDeployment } from './fixtures/deployment.ts'

const signal = new AbortController().signal
it('reads Git evidence from configured snapshots without changing the checkout or allowing arbitrary arguments', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'shiori-history-'))
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.org',
    '-c', 'commit.gpgSign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8' })
  try {
    git('init', '-q', '-b', 'main')
    const file = join(cwd, 'test file')
    writeFileSync(file, 'old code\n')
    git('add', '--', 'test file')
    git('commit', '-qm', 'first')
    git('tag', 'v1')
    writeFileSync(file, 'new code\n')
    git('commit', '-qam', 'Fix startup')
    writeFileSync(file, 'local edit\n')
    const before = git('diff')
    const deployment = testDeployment({ shiori: { ownerId: 'owner', appId: 'bot', botId: 'bot', userCli: '/bin/false', repositories: [cwd] } })
    const tool = inspectTool(new Commands(() => deployment, {}, signal))
    const run = async (op: string, fields = {}) =>
      (await tool.execute(tool.schema.parse({ op, repo: basename(cwd), ...fields }), signal) as { text: string }).text
    // The Responses schema parser rejects the JS NUL escape as a backreference.
    expect(JSON.stringify(z.toJSONSchema(tool.schema))).not.toContain('\\\\0')
    for (const query of ['bad\0query', 'bad\nquery']) await expect(run('grep', { query })).rejects.toThrow()
    expect(await run('log', { query: 'startup' })).toContain('Fix startup')
    expect(await run('refs', { query: 'v1' })).toContain('v1')
    expect(await run('contains', { rev: 'HEAD' })).not.toContain('v1')
    expect(await run('show', { rev: 'v1', path: 'test file' })).toBe('old code\n')
    expect(await run('show')).toContain('+new code')
    expect(await run('diff', { base: 'v1' })).toContain('-old code')
    expect(await run('grep', { query: 'new' })).toContain('test file:1:new code')
    expect(await run('grep', { query: '--output=no' })).toBe('')
    expect(await run('files')).toContain('test file')
    for (const args of [{ op: 'push' }, { rev: '--output=bad' }, { path: '../other' }, { path: 'a/.git/config' },
      { path: '/etc/passwd' }, { path: ':(glob)foo' }, { args: ['--help'] }, { repo: '/tmp' }]) {
      await expect(run('show', args)).rejects.toThrow()
    }
    expect(git('diff')).toBe(before)
    expect(git('status', '--short')).toBe(' M "test file"\n')
  } finally { rmSync(cwd, { recursive: true, force: true }) }
})

it('reads PR patches in pages with narrow fields, without assuming every change has a patch', async () => {
  const commands = new Commands(() => testDeployment(), {}, signal)
  const changed = { filename: 'example', status: 'modified', additions: 1, deletions: 1 }
  const gh = vi.spyOn(commands, 'gh').mockResolvedValue([{ ...changed, patch: '+x', ignored: 42 }, ...Array(9).fill(changed)])
  const result = await readGithub(commands, 'github/pulls/42/files/1')
  expect(result).toEqual({ files: [{ ...changed, patch: '+x' }, ...Array(9).fill(changed)], next_resource: 'github/pulls/42/files/2' })
  expect(gh).toHaveBeenCalledWith(['api', 'repos/acme/widgets/pulls/42/files?per_page=10&page=1'])
  await expect(readGithub(commands, 'github/issues/42/files/1')).rejects.toThrow()
})
