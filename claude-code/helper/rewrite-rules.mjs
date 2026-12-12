// A few commands print pages of progress the agent never needs. Only a single, simple command is touched
// (no pipes, chains, redirects or subshells), only to add a quieter flag, and only when no verbosity flag is there.
const SIMPLE = /^[\w@./:=+-][\w@./:=+\-\s"']*$/;

const RULES = [
  { re: /^(npm|pnpm)\s+(install|i|ci|add)\b/, skip: /--loglevel|--silent|-s\b|--verbose|-d\b/, add: " --no-audit --no-fund --loglevel=error" },
  { re: /^yarn(\s+(install|add)\b|$)/, skip: /--silent|--verbose/, add: " --silent" },
  { re: /^(pip3?|python3? -m pip)\s+install\b/, skip: /\s-q\b|--quiet|\s-v\b|--verbose/, add: " -q" },
  { re: /^(cargo)\s+(build|test|check)\b/, skip: /\s-q\b|--quiet|\s-v\b|--verbose/, add: " -q" },
  { re: /^brew\s+install\b/, skip: /--quiet|-q\b|--verbose|-v\b/, add: " --quiet" }
];

/** The quieter command, or null to leave it as it is. */
export function rewrite(command) {
  const c = String(command ?? "").trim();
  if (!c || !SIMPLE.test(c) || /[;&|<>`$()]/.test(c)) return null;
  for (const r of RULES) if (r.re.test(c) && !r.skip.test(c)) return c + r.add;
  return null;
}
