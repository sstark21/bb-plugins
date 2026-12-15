#!/usr/bin/env node
// Fails when tracked files or any commit (message, author, patch) carry something private.
// Generic shapes are listed here. Personal words must not live in a public repository:
// they come from PRIVATE_PATTERNS (one regex per line) or from the file
// PRIVATE_PATTERNS_FILE, by default ~/.config/bb-plugins/private-patterns.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });

const generic = [
  ["home directory path", /\/(Users|home)\/[A-Za-z0-9._-]+\//],
  ["bb thread, project, environment or host id", /\b(thr|proj|env|host)_[a-z0-9]{10}\b/],
  ["email address", /[A-Za-z0-9._%+-]+@(?!users\.noreply\.github\.com|anthropic\.com|example\.(com|org))[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/],
];

const listFile = process.env.PRIVATE_PATTERNS_FILE ?? join(homedir(), ".config", "bb-plugins", "private-patterns");
const listText = process.env.PRIVATE_PATTERNS || (existsSync(listFile) ? readFileSync(listFile, "utf8") : "");
const personal = listText
  .split("\n")
  .map((line) => line.trim())
  .filter((line) => line && !line.startsWith("#"))
  .map((line) => ["private pattern", new RegExp(line, "i")]);

// Cyrillic belongs only in dictionaries (strings and detection word lists), Russian
// READMEs and skill trigger phrases.
const cyrillicAllowed = /(^|\/)((strings|words)(\.test)?\.ts|README\.ru\.md|SKILL\.md)$/;

const failures = [];
const scan = (where, text, patterns) => {
  text.split("\n").forEach((line, i) => {
    for (const [label, pattern] of patterns) {
      // Personal matches are not echoed: CI logs of a public repository are public.
      if (pattern.test(line)) failures.push(`${where}:${i + 1}: ${label}`);
    }
  });
};

for (const file of git("ls-files", "-z").split("\0").filter(Boolean)) {
  const content = readFileSync(file);
  if (content.includes(0)) continue;
  const patterns = [...generic, ...personal];
  if (!cyrillicAllowed.test(file)) patterns.push(["Cyrillic outside dictionary files", /\p{Script=Cyrillic}/u]);
  scan(file, `${file}\n${content.toString("utf8")}`, patterns);
}

scan("git history", git("log", "--all", "-p", "--format=commit %H%n%an <%ae>%n%cn <%ce>%n%B"), [...generic, ...personal]);
scan("git refs", git("for-each-ref", "--format=%(refname) %(taggername) %(taggeremail) %(contents)"), [...generic, ...personal]);

// A local UTC offset tells where the author is. Only the owner's commits and tags
// are held to UTC, so contributors in other time zones still pass.
const owner = "40345316+sstark21@users.noreply.github.com";
const dated = [
  git("log", "--all", "--date=raw", "--format=%h|%ae|%ad%n%h|%ce|%cd"),
  git("for-each-ref", "--format=%(refname:short)|%(taggeremail:trim)|%(taggerdate:raw)", "refs/tags"),
].join("\n");
for (const line of dated.split("\n")) {
  const [ref, email, date] = line.split("|");
  if (email === owner && date && !date.endsWith(" +0000")) failures.push(`${ref}: owner's date is not in UTC`);
}

console.log(`Leak check: ${generic.length} generic and ${personal.length} personal patterns.`);
if (personal.length === 0) console.log("No personal pattern list found; only generic shapes were checked.");
if (failures.length > 0) {
  console.error(failures.slice(0, 50).join("\n"));
  console.error(`Leak check failed: ${failures.length} matches.`);
  process.exit(1);
}
console.log("Leak check passed.");
