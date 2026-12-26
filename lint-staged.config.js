import path from 'node:path';

// A single ordered task keeps full unit tests inside lint-staged's stash window.
// --hide-all also hides completely unstaged tracked files and untracked files.
export default {
  '*': (files) => {
    const quote = (file) => JSON.stringify(file);
    const code = files.filter((file) => /\.[cm]?[jt]sx?$/.test(file));
    const formatted = files.filter((file) =>
      /\.(?:[cm]?[jt]sx?|jsonc?|md|ya?ml|css|html)$/.test(file),
    );
    const testNeeded = files.some((file) => {
      const relative = path.relative(process.cwd(), file);
      return (
        /\.[cm]?[jt]sx?$/.test(file) ||
        /(?:^|\/)(?:package\.json|pnpm-(?:lock|workspace)\.yaml|\.npmrc|tsconfig[^/]*\.json|wrangler\.jsonc?)$/.test(
          relative,
        )
      );
    });
    return [
      ...(code.length
        ? [`eslint --fix --max-warnings=0 ${code.map(quote).join(' ')}`]
        : []),
      ...(formatted.length
        ? [`prettier --write ${formatted.map(quote).join(' ')}`]
        : []),
      ...(testNeeded ? ['pnpm run test:unit'] : []),
    ];
  },
};
