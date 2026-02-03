# gh-daily-brief

Generate a concise Markdown daily brief for a GitHub repository, using the GitHub CLI (`gh api`) under the hood.

## Install

```bash
npm install -g gh-daily-brief
# or (dev) from a clone
npm install
npm link
```

Prereqs:
- Node.js 20+
- GitHub CLI authenticated (`gh auth login`)

## Usage

```bash
gh-daily-brief --repo tt2g89/some-repo

gh-daily-brief --repo tt2g89/some-repo --since 2026-02-02 --until 2026-02-03 --include-workflows

gh-daily-brief --repo tt2g89/some-repo --out /tmp/brief.md
```

## Output

Sections:
- Merged PRs in range
- Open PRs updated in range
- Issues opened in range
- (optional) Workflow runs created in range

## Development

```bash
npm test
```
