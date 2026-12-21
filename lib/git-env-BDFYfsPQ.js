//#region src/infra/git-env.ts
const gitChildEnv = (env) => ({
	...env,
	GIT_CONFIG_COUNT: "0"
});
//#endregion
export { gitChildEnv as t };
