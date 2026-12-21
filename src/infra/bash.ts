import { SandboxBashExecutor } from '@deepseek-ai/dsh-bash-sandbox'
import { gitChildEnv } from './git-env.ts'

/** Superagent's two presets use DSH's normal sandbox with the same Git environment as ticket preparation. */
export default class SuperagentBash extends SandboxBashExecutor {
  override resolve(request: Parameters<SandboxBashExecutor['resolve']>[0]): ReturnType<SandboxBashExecutor['resolve']> {
    return super.resolve({ ...request, env: gitChildEnv(request.env) })
  }
}
