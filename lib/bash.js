import { t as gitChildEnv } from "./git-env-BDFYfsPQ.js";
import { SandboxBashExecutor } from "@deepseek-ai/dsh-bash-sandbox";
//#region src/infra/bash.ts
/** Superagent's two presets use DSH's normal sandbox with the same Git environment as ticket preparation. */
var SuperagentBash = class extends SandboxBashExecutor {
	resolve(request) {
		return super.resolve({
			...request,
			env: gitChildEnv(request.env)
		});
	}
};
//#endregion
export { SuperagentBash as default };
