/**
 * GitHub fetch tool — pulls enough real content from a public repo that the
 * Builder LLM can generate an Agent grounded in reality (not guessed from the
 * URL alone). No Octokit dep — plain fetch + GITHUB_TOKEN.
 *
 * Contract:
 *   detectGithubUrl(text) → owner/repo or null
 *   fetchRepo(owner, repo) → { name, description, readme, tree, topFiles }
 *     (all pieces are size-capped so the combined context stays under ~8KB)
 */

export interface GithubRepoContext {
  owner: string;
  repo: string;
  url: string;
  name: string;
  description: string | null;
  language: string | null;
  stars: number;
  readme: string;
  /** Top-level entries (name + type), capped. */
  tree: Array<{ name: string; type: "file" | "dir" }>;
  /** Small, high-signal files pulled verbatim (e.g. package.json, pyproject.toml). */
  topFiles: Array<{ path: string; content: string }>;
}

const GITHUB_URL_RE = /github\.com\/([\w.-]+)\/([\w.-]+?)(?:\/|\.git|$|\?|#)/i;

const README_MAX = 4000;
const FILE_MAX = 800;
const TREE_MAX = 40;

export function detectGithubUrl(text: string): { owner: string; repo: string; url: string } | null {
  if (!text) return null;
  const m = text.match(GITHUB_URL_RE);
  if (!m) return null;
  const owner = m[1];
  const repo = (m[2] ?? "").replace(/\.git$/, "");
  if (!owner || !repo) return null;
  return { owner, repo, url: `https://github.com/${owner}/${repo}` };
}

function authHeaders(): Record<string, string> {
  const h: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "atoms-builder",
  };
  const token = process.env.GITHUB_TOKEN;
  if (token) h.Authorization = `Bearer ${token}`;
  return h;
}

async function gh<T>(path: string): Promise<T | null> {
  try {
    const res = await fetch(`https://api.github.com${path}`, {
      headers: authHeaders(),
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

async function ghRaw(path: string): Promise<string | null> {
  try {
    const res = await fetch(`https://api.github.com${path}`, {
      headers: { ...authHeaders(), Accept: "application/vnd.github.raw" },
    });
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  }
}

interface RepoMeta {
  name: string;
  description: string | null;
  language: string | null;
  stargazers_count: number;
}

interface TreeEntry {
  name: string;
  path: string;
  type: "file" | "dir";
}

/** Files worth pulling verbatim — they define the repo's purpose/behaviour. */
const HIGH_SIGNAL_FILES = ["package.json", "pyproject.toml", "Cargo.toml", "go.mod", "CLAUDE.md", "AGENTS.md", "SKILL.md"];

export async function fetchRepo(owner: string, repo: string): Promise<GithubRepoContext | null> {
  const meta = await gh<RepoMeta>(`/repos/${owner}/${repo}`);
  if (!meta) return null;

  const [readmeRaw, treeRaw] = await Promise.all([ghRaw(`/repos/${owner}/${repo}/readme`), gh<TreeEntry[]>(`/repos/${owner}/${repo}/contents`)]);

  const tree: GithubRepoContext["tree"] = Array.isArray(treeRaw) ? treeRaw.slice(0, TREE_MAX).map((e) => ({ name: e.name, type: e.type })) : [];

  const topFiles: GithubRepoContext["topFiles"] = [];
  const availableNames = new Set(tree.map((e) => e.name));
  for (const name of HIGH_SIGNAL_FILES) {
    if (!availableNames.has(name)) continue;
    const content = await ghRaw(`/repos/${owner}/${repo}/contents/${name}`);
    if (content) {
      topFiles.push({
        path: name,
        content: content.length > FILE_MAX ? content.slice(0, FILE_MAX) + "\n…[truncated]" : content,
      });
    }
    // Cap at 3 files to keep context small.
    if (topFiles.length >= 3) break;
  }

  return {
    owner,
    repo,
    url: `https://github.com/${owner}/${repo}`,
    name: meta.name,
    description: meta.description,
    language: meta.language,
    stars: meta.stargazers_count ?? 0,
    readme: readmeRaw ? (readmeRaw.length > README_MAX ? readmeRaw.slice(0, README_MAX) + "\n…[truncated]" : readmeRaw) : "",
    tree,
    topFiles,
  };
}

/** Serialize into a compact prompt block the LLM can reliably parse. */
export function formatRepoContext(ctx: GithubRepoContext): string {
  const lines: string[] = [
    "<github-context>",
    `repo: ${ctx.owner}/${ctx.repo}`,
    `url: ${ctx.url}`,
    `description: ${ctx.description ?? "(none)"}`,
    `language: ${ctx.language ?? "(unknown)"}  stars: ${ctx.stars}`,
    "",
    "top-level:",
    ...ctx.tree.map((e) => `  - ${e.name}${e.type === "dir" ? "/" : ""}`),
  ];
  if (ctx.topFiles.length) {
    lines.push("", "key files:");
    for (const f of ctx.topFiles) {
      lines.push(`--- ${f.path} ---`, f.content);
    }
  }
  lines.push("", "readme:", ctx.readme || "(empty)", "</github-context>");
  return lines.join("\n");
}
