import { posix } from "node:path";

export const MAX_SOURCE_LINES = 1000;

/** Count physical lines, including blanks/comments; a final newline is not an extra line. */
export function countSourceLines(source) {
  if (!source.length) return 0;
  const lines = source.split(/\r\n|\n|\r/);
  return lines.length - Number(lines.at(-1) === "");
}

/** Source, tests, styles, migrations, scripts and workflow/config code. Not datasets or lockfiles. */
export function isSourceFile(path) {
  return /\.(?:[cm]?[jt]sx?|css|scss|sass|less|sql|py|sh|bash|zsh|ps1|bat|cmd|ya?ml|jsonc|html?|vue|svelte|go|rs|java|kt|kts|c|cc|cpp|h|hpp|rb|php|cs|swift|toml)$/i.test(path) ||
    /(?:^|\/)(?:Dockerfile(?:\.[^/]+)?|Makefile|Jenkinsfile)$/i.test(path);
}

const AI_ROOT = "apps/server/src/auction-intelligence/";

/** The portable AI core may import its own modules and the existing monotonic clock. */
export function isAllowedAiImport(importer, specifier) {
  if (specifier === "node:perf_hooks") return true;
  if (!specifier.startsWith("./") && !specifier.startsWith("../")) return false;
  return posix.normalize(posix.join(posix.dirname(importer),specifier)).startsWith(AI_ROOT);
}

export function checkSourceLimits(files) {
  return files.filter(f => f.lines > MAX_SOURCE_LINES);
}
