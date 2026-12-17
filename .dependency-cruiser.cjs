/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: "no-circular",
      severity: "error",
      from: {},
      to: { circular: true },
    },
    {
      name: "shared-has-no-internal-deps",
      severity: "error",
      from: { path: "^src/shared" },
      to: { path: "^src/", pathNot: "^src/shared" },
    },
    {
      name: "core-does-not-import-connect-or-cli",
      severity: "error",
      from: { path: "^src/(learning|retrieval|skill)" },
      to: { path: "^src/(connect|cli)" },
    },
    {
      name: "client-adapters-are-independent",
      severity: "error",
      from: { path: "^src/connect/claude-code" },
      to: { path: "^src/connect/(opencode|codex|paperclip)" },
    },
    {
      name: "no-orphans",
      severity: "warn",
      from: { orphan: true, pathNot: "^src/cli/index\\.ts$" },
      to: {},
    },
  ],
  options: {
    parser: "swc",
    doNotFollow: { path: "node_modules" },
    tsConfig: { fileName: "tsconfig.json" },
    exclude: { path: "(^|/)(dist|node_modules|tests)/" },
  },
};
