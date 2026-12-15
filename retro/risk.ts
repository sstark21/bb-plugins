// Which proposed files can execute something: the page warns before «Apply».
const RUNS_CODE = [
  /(^|\/)(\.husky|hooks|\.git-hooks)\//,
  /(^|\/)(settings(\.local)?\.json|hooks\.json|\.mcp\.json|package\.json|Makefile|justfile)$/,
  /\.(sh|bash|zsh|fish|ps1|py|rb|pl|js|mjs|cjs|jsx|ts|mts|tsx)$/,
  /(^|\/)\.(github|circleci)\/.*\.ya?ml$/,
  /(^|\/)(config\.toml|\.pre-commit-config\.yaml)$/,
];

export function runsCode(file: string): boolean {
  return RUNS_CODE.some((pattern) => pattern.test(file));
}
