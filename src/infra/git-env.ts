// DSH strips inherited GIT_CONFIG_KEY_n but keeps GIT_CONFIG_COUNT. Git rejects
// that incomplete list even for read-only operations. Reset it per child process.
export const gitChildEnv = (env?: Record<string, string>): Record<string, string> =>
  ({ ...env, GIT_CONFIG_COUNT: '0' })
