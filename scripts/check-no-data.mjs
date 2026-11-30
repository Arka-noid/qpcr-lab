// Fails if any lab-data file is tracked or staged in git.
// Run by CI on every push, and locally with `npm run check-data`.
import { execFileSync } from "node:child_process";

const FORBIDDEN = /\.(zpcr|pcrd|rdml|xlsx?|plateread|dcal|wcal)$|(^|\/)local-data\//i;
const files = execFileSync("git", ["ls-files", "--cached"], { encoding: "utf8" }).split("\n").filter(Boolean);
const bad = files.filter((f) => FORBIDDEN.test(f));
if (bad.length) {
  console.error("Lab data files must not be committed to this repository:\n  " + bad.join("\n  "));
  console.error("Remove them with: git rm --cached <file>");
  process.exit(1);
}
console.log(`OK: ${files.length} tracked files, no lab data.`);
