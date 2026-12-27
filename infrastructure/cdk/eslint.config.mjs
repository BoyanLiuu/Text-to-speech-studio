import rootConfig from "../../packages/server/eslint.config.mjs";

/**
 * The server package's rules, unchanged.
 *
 * This package is server-side TypeScript with no React and no browser globals,
 * which is exactly what that config already describes. A second configuration
 * would be a second place for the rules to drift.
 */
export default rootConfig;
