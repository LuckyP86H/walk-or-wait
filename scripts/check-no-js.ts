import { readdirSync } from "node:fs";
import { extname, join, relative } from "node:path";

const DISALLOWED_EXTENSIONS = new Set([".js", ".jsx", ".mjs", ".cjs"]);
const IGNORED_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  ".wrangler",
  "playwright-report",
  "test-results",
  "coverage",
]);

function findDisallowedFiles(dir: string, root: string): string[] {
  const violations: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (IGNORED_DIRS.has(entry.name)) {
        continue;
      }
      violations.push(...findDisallowedFiles(join(dir, entry.name), root));
      continue;
    }

    if (DISALLOWED_EXTENSIONS.has(extname(entry.name).toLowerCase())) {
      violations.push(relative(root, join(dir, entry.name)));
    }
  }
  return violations;
}

const repoRoot = process.cwd();
const found = findDisallowedFiles(repoRoot, repoRoot).sort();

if (found.length > 0) {
  console.error(`Found ${found.length} disallowed JavaScript file(s):`);
  for (const file of found) {
    console.error(`  - ${file}`);
  }
  process.exit(1);
}

console.log("OK: zero .js/.jsx/.mjs/.cjs files in repository.");
