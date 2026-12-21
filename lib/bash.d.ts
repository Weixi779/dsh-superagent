import { SandboxBashExecutor } from "@deepseek-ai/dsh-bash-sandbox";
//#region src/infra/bash.d.ts
/** Superagent's two presets use DSH's normal sandbox with the same Git environment as ticket preparation. */
declare class SuperagentBash extends SandboxBashExecutor {
  resolve(request: Parameters<SandboxBashExecutor['resolve']>[0]): ReturnType<SandboxBashExecutor['resolve']>;
}
//#endregion
export { SuperagentBash as default };