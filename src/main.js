import { spawnSync } from 'node:child_process';
import fs from 'node:fs';

function usage(exitCode = 0) {
  const text = `gh-daily-brief - GitHub daily Markdown brief (via gh)

Usage:
  gh-daily-brief --repo owner/name [--since YYYY-MM-DD] [--until YYYY-MM-DD] [--out path] [--include-workflows]

Options:
  --repo                Required. GitHub repo in owner/name form.
  --since               Start date (UTC) YYYY-MM-DD. Default: yesterday (UTC).
  --until               End date (UTC) YYYY-MM-DD. Default: today (UTC).
  --out                 Output file path. Default: stdout.
  --include-workflows    Include recent GitHub Actions workflow runs.
  --help                Show this help.

Notes:
- Uses the GitHub CLI (gh). Ensure: gh auth status is logged in.
`;
  process.stdout.write(text);
  process.exit(exitCode);
}

function parseArgs(argv) {
  const out = { includeWorkflows: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') usage(0);
    if (a === '--include-workflows') { out.includeWorkflows = true; continue; }

    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${a}`);
      return argv[++i];
    };

    if (a === '--repo') out.repo = next();
    else if (a === '--since') out.since = next();
    else if (a === '--until') out.until = next();
    else if (a === '--out') out.outPath = next();
    else throw new Error(`Unknown arg: ${a}`);
  }
  if (!out.repo) throw new Error('Missing required --repo owner/name');
  return out;
}

function isoDateUTC(d) {
  // YYYY-MM-DD in UTC
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function defaultDates() {
  const now = new Date();
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const yesterday = new Date(today.getTime() - 24 * 60 * 60 * 1000);
  return { since: isoDateUTC(yesterday), until: isoDateUTC(today) };
}

function gh(args, { input } = {}) {
  const res = spawnSync('gh', args, {
    encoding: 'utf8',
    input: input ?? undefined,
    maxBuffer: 50 * 1024 * 1024,
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    const stderr = (res.stderr || '').trim();
    const stdout = (res.stdout || '').trim();
    const detail = [stderr, stdout].filter(Boolean).join('\n');
    throw new Error(`gh ${args.join(' ')} failed (exit ${res.status})${detail ? `\n${detail}` : ''}`);
  }
  return res.stdout;
}

function graphqlSearchAll(query) {
  const q = `query($q:String!, $after:String) {
    search(query:$q, type:ISSUE, first:100, after:$after) {
      pageInfo { hasNextPage endCursor }
      nodes {
        ... on PullRequest { title number url mergedAt updatedAt createdAt author { login } }
        ... on Issue { title number url createdAt updatedAt author { login } }
      }
    }
  }`;

  let after = null;
  const nodes = [];
  for (;;) {
    const variables = { q: query, after };
    const out = gh([
      'api', 'graphql',
      '-f', `query=${q}`,
      '-f', `variables=${JSON.stringify(variables)}`,
    ]);
    const parsed = JSON.parse(out);
    const chunk = parsed?.data?.search?.nodes ?? [];
    nodes.push(...chunk);
    const pi = parsed?.data?.search?.pageInfo;
    if (!pi?.hasNextPage) break;
    after = pi.endCursor;
  }
  return nodes;
}

function mdEscape(s) {
  return String(s).replace(/[\r\n]+/g, ' ').trim();
}

function mdList(items, lineFn) {
  if (!items.length) return 'None\n';
  return items.map((it) => `- ${lineFn(it)}`).join('\n') + '\n';
}

function formatDate(iso) {
  if (!iso) return '';
  try { return new Date(iso).toISOString().replace('.000Z', 'Z'); } catch { return String(iso); }
}

function section(title, body) {
  return `## ${title}\n\n${body}\n`;
}

function getOwnerRepo(repo) {
  const [owner, name] = String(repo).split('/');
  if (!owner || !name) throw new Error(`Invalid --repo value: ${repo} (expected owner/name)`);
  return { owner, name };
}

function fetchWorkflowRuns({ owner, name, since, until }) {
  // Use REST; fetch recent runs and filter by created_at date range.
  // We use --paginate + --slurp to collect all pages; then flatten.
  const endpoint = `/repos/${owner}/${name}/actions/runs?per_page=100`;
  const raw = gh(['api', endpoint, '--paginate', '--slurp']);
  const pages = JSON.parse(raw); // array of page objects
  const runs = pages.flatMap((p) => p.workflow_runs || []);

  const sinceTime = Date.parse(`${since}T00:00:00Z`);
  const untilTime = Date.parse(`${until}T23:59:59Z`);
  return runs
    .filter((r) => {
      const t = Date.parse(r.created_at);
      return Number.isFinite(t) && t >= sinceTime && t <= untilTime;
    })
    .slice(0, 50);
}

export async function main(argv) {
  const args = parseArgs(argv);
  const defaults = defaultDates();
  const since = args.since ?? defaults.since;
  const until = args.until ?? defaults.until;

  // basic sanity check
  if (!/^\d{4}-\d{2}-\d{2}$/.test(since)) throw new Error(`Invalid --since: ${since}`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(until)) throw new Error(`Invalid --until: ${until}`);

  // quick auth check (more helpful error)
  try {
    gh(['auth', 'status']);
  } catch (e) {
    throw new Error(`GitHub CLI not authenticated. Run: gh auth login\n\n${e.message}`);
  }

  const { owner, name } = getOwnerRepo(args.repo);

  const mergedPrs = graphqlSearchAll(`repo:${owner}/${name} is:pr is:merged merged:${since}..${until}`)
    .filter((n) => n?.mergedAt);

  const openUpdatedPrs = graphqlSearchAll(`repo:${owner}/${name} is:pr is:open updated:${since}..${until}`)
    .filter((n) => !n?.mergedAt);

  const issuesOpened = graphqlSearchAll(`repo:${owner}/${name} is:issue created:${since}..${until}`);

  let md = '';
  md += `# Daily brief: ${owner}/${name}\n\n`;
  md += `**Range (UTC):** ${since} → ${until}\n\n`;

  md += section(
    'Merged PRs',
    mdList(mergedPrs, (pr) => {
      const who = pr?.author?.login ?? 'unknown';
      return `[#${pr.number}](${pr.url}) ${mdEscape(pr.title)} — @${who} — merged ${formatDate(pr.mergedAt)}`;
    })
  );

  md += section(
    'Open PRs updated',
    mdList(openUpdatedPrs, (pr) => {
      const who = pr?.author?.login ?? 'unknown';
      const t = pr.updatedAt ?? pr.createdAt;
      return `[#${pr.number}](${pr.url}) ${mdEscape(pr.title)} — @${who} — updated ${formatDate(t)}`;
    })
  );

  md += section(
    'Issues opened',
    mdList(issuesOpened, (iss) => {
      const who = iss?.author?.login ?? 'unknown';
      return `[#${iss.number}](${iss.url}) ${mdEscape(iss.title)} — @${who} — opened ${formatDate(iss.createdAt)}`;
    })
  );

  if (args.includeWorkflows) {
    const runs = fetchWorkflowRuns({ owner, name, since, until });
    md += section(
      'Workflow runs',
      mdList(runs, (r) => {
        const concl = r.conclusion ? `/${r.conclusion}` : '';
        return `[${mdEscape(r.name)}](${r.html_url}) — ${r.status}${concl} — ${formatDate(r.created_at)}`;
      })
    );
  }

  if (args.outPath) {
    fs.writeFileSync(args.outPath, md, 'utf8');
  } else {
    process.stdout.write(md);
  }
}
