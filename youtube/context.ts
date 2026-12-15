// What the owner already has, so the generator does not propose it again:
// project rules, installed plugins and owner skills. Read from disk by the
// plugin and handed to the run as one file.
import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export type Project = { name: string; id: string | null; path: string | null };
export type PluginDir = { id: string; rootDir: string };

/** Setting form: "web, api=api-dev": task label, then the bb project name if it differs. */
export function parseProjects(setting: string): { name: string; bbName: string }[] {
  return setting.split(",").flatMap((part) => {
    const [name, bbName] = part.split("=").map((s) => s.trim());
    return name ? [{ name, bbName: bbName || name }] : [];
  });
}

const head = async (file: string, max: number): Promise<string> => (await readFile(file, "utf8").catch(() => "")).slice(0, max).trim();

async function skills(dir: string): Promise<string[]> {
  const names = await readdir(dir).catch(() => []);
  const lines = await Promise.all(
    names.sort().map(async (name) => {
      const description = /^description:\s*(.+)$/m.exec(await head(join(dir, name, "SKILL.md"), 2000))?.[1];
      return description ? `- ${name}: ${description.slice(0, 220)}` : null;
    }),
  );
  return lines.filter((l): l is string => l !== null);
}

/**
 * With `shareRules` off the run learns only the project names. With it on it
 * also reads the start of the general and the project rules, the owner's local
 * plugins and skills, so that it does not propose what is already there.
 */
export async function buildContext(projects: Project[], plugins: PluginDir[], shareRules: boolean, home = homedir()): Promise<string> {
  if (!shareRules) {
    const names = projects.map((p) => `- ${p.name}`).join("\n");
    return `# The owner's projects\n\nOnly the names are known: the owner did not share what the projects contain or already have. Propose what an actively developed software project would gain from, and start "what" with checking that it is not already there.\n\n${names}\n`;
  }
  const parts = ["# What the owner already has", "## General agent rules", await head(join(home, ".bb/AGENTS.md"), 3000)];
  for (const p of projects) {
    if (!p.path) continue;
    const rules = (await head(join(p.path, "AGENTS.md"), 2500)) || (await head(join(p.path, "CLAUDE.md"), 2500));
    parts.push(`## Project ${p.name}: start of its rules`, rules || "no rules");
  }
  parts.push("## Local bb plugins (the agent harness)");
  for (const plugin of [...plugins].sort((a, b) => a.id.localeCompare(b.id))) {
    const overview = await head(join(plugin.rootDir, "PLUGIN_OVERVIEW.md"), 400);
    let description = "";
    try {
      description = (JSON.parse(await head(join(plugin.rootDir, "package.json"), 20_000)) as { bb?: { description?: string } }).bb?.description ?? "";
    } catch {
      // A plugin without a readable package.json is listed by its id alone.
    }
    parts.push(`- ${plugin.id}: ${(overview || description).replace(/\s+/g, " ")}`);
  }
  parts.push("## The owner's skills", (await skills(join(home, ".bb/skills"))).join("\n"));
  return `${parts.filter(Boolean).join("\n\n").slice(0, 45_000)}\n`;
}
