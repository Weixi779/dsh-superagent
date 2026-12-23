/** Bounded, shell-free history and source reads for a Shiori worker without command execution. */
import { basename } from 'node:path'
import { z } from 'zod'
import { CliError, type Commands } from '../../infra/commands.ts'
import type { Tool } from './tool.ts'

const revision = z.string().max(200).regex(/^[A-Za-z0-9_][A-Za-z0-9_./~^-]*$/).refine(value => !value.includes('..'))
const path = z.string().min(1).max(500).refine(value => !/^[/-]|[\\:\0]/.test(value)
  && !value.split('/').some(part => !part || part === '.' || part === '..' || part.toLowerCase() === '.git'))
const schema = z.object({
  op: z.enum(['repos', 'refs', 'contains', 'log', 'show', 'diff', 'grep', 'files']),
  repo: z.string().optional().describe('Configured repository basename from repos.'),
  rev: revision.optional().describe('Revision, default HEAD. For log, omit to search all refs.'),
  base: revision.optional().describe('Base revision for diff.'),
  path: path.optional().describe('Literal repository-relative path. For show, read the committed file.'),
  query: z.string().trim().min(1).max(300).regex(/^[^\x00\n]+$/).optional().describe('Literal search in code (grep), commit messages (log) or ref names (refs).'),
  offset: z.number().int().min(0).optional(),
}).strict()
const PAGE = 12000

export function inspectTool(commands: Commands): Tool<typeof schema> {
  return {
    name: 'orchestrator_git',
    description: 'Read local Git snapshots without fetching. Start with repos. Use refs, contains (branches and tags), log (latest 100), show, diff, grep or files. Continue with next_offset.',
    schema,
    execute: async ({ op, repo, rev, base, path, query, offset = 0 }, signal) => {
      const roots = commands.deployment.shiori?.repositories ?? []
      const names = roots.map(dir => basename(dir))
      if (op === 'repos') return { repositories: names }
      const cwd = roots.find(dir => basename(dir) === repo)
      if (!cwd) throw new Error('Choose a configured repo from repos')
      const target = rev ?? 'HEAD'
      const paths = path ? ['--', path] : ['--']
      const safeDiff = ['--no-ext-diff', '--no-textconv', '--no-color']
      const args = (): string[] => {
        switch (op) {
          case 'refs': return ['for-each-ref', '--format=%(refname:short) %(objectname:short)']
          case 'contains': return ['for-each-ref', '--format=%(refname:short)', '--contains=' + target]
          case 'log': return ['log', ...safeDiff, '--no-show-signature', '-100', '--format=%h %as %s', ...(query ? ['-i', '-F', '--grep=' + query] : []), rev ?? '--all', ...paths]
          case 'show': return path ? ['cat-file', 'blob', target + ':' + path] : ['show', ...safeDiff, '--no-show-signature', target, '--']
          case 'diff':
            if (!base) throw new Error('diff requires base')
            return ['diff', ...safeDiff, base, target, ...paths]
          case 'grep':
            if (!query) throw new Error('grep requires query')
            return ['grep', '--no-textconv', '-n', '-I', '-F', '-e', query, target, ...paths]
          case 'files': return ['ls-tree', '-r', '--name-only', target, ...paths]
        }
      }
      let output = await commands.withSignal(signal).run('git', ['--no-optional-locks', '--no-pager', '--literal-pathspecs', '--git-dir=.git', '--work-tree=.',
        '-c', 'core.fsmonitor=false', '-c', 'log.showSignature=false', ...args()], cwd).catch((error: unknown) => {
        if (op === 'grep' && error instanceof CliError && error.exitCode === 1) return ''
        throw error
      })
      if (op === 'refs' && query) output = output.split('\n').filter(line => line.includes(query)).join('\n')
      return { text: output.slice(offset, offset + PAGE), ...output.length > offset + PAGE ? { next_offset: offset + PAGE } : {} }
    },
  }
}
