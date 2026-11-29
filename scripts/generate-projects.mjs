// Generates the "Open source projects" section of profile/README.md from the
// organization's public repositories: one card per repository (light and
// dark SVG in profile/assets/projects/) plus live badges.
//
//   GITHUB_TOKEN=... node scripts/generate-projects.mjs
//
// Card text comes from the repository itself: description, topics, language,
// license and latest release. Optional per-repository settings live in
// profile/projects.json. The project icon is the repository's
// .github/logo.svg (or the `icon` path from projects.json); without one a
// letter tile is drawn.
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const ORG = process.env.GITHUB_ORG || 'EversIT';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const README = join(ROOT, 'profile', 'README.md');
const ASSETS = join(ROOT, 'profile', 'assets', 'projects');
// Absolute URLs: the GitHub mobile app resolves neither relative image paths
// nor <picture> sources in the org profile, and does not render SVG. Its
// <img> fallback therefore points at a PNG; browsers use the SVG sources.
const RAW = `https://raw.githubusercontent.com/${ORG}/.github/main/profile/assets/projects`;
const START = '<!-- projects:start -->';
const END = '<!-- projects:end -->';

const config = JSON.parse(readFileSync(join(ROOT, 'profile', 'projects.json'), 'utf8'));

// ---- GitHub API -----------------------------------------------------------

async function api(path, { raw = false, optional = false } = {}) {
  const res = await fetch(`https://api.github.com${path}`, {
    headers: {
      Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json',
      'User-Agent': `${ORG}-profile-generator`,
      ...(process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}),
    },
  });
  if (optional && res.status === 404) return null;
  if (!res.ok) throw new Error(`GET ${path}: ${res.status} ${await res.text()}`);
  return raw ? res.text() : res.json();
}

async function loadProjects() {
  const repos = await api(`/orgs/${ORG}/repos?type=public&per_page=100`);
  const hidden = new Set(['.github', ...(config.hidden || [])]);
  const list = repos.filter((r) => !r.fork && !r.archived && !r.private && !hidden.has(r.name));
  const projects = await Promise.all(
    list.map(async (r) => {
      const settings = config.projects?.[r.name] || {};
      const release = await api(`/repos/${ORG}/${r.name}/releases/latest`, { optional: true });
      let icon = null;
      for (const p of [settings.icon, '.github/logo.svg'].filter(Boolean)) {
        icon = await api(`/repos/${ORG}/${r.name}/contents/${p}?ref=${r.default_branch}`, {
          raw: true,
          optional: true,
        });
        if (icon) break;
      }
      return {
        name: r.name,
        url: r.html_url,
        branch: r.default_branch,
        description: settings.description || r.description || '',
        topics: settings.chips || chipsFromTopics(r.topics || []),
        language: r.language || '',
        license: r.license?.spdx_id && r.license.spdx_id !== 'NOASSERTION' ? r.license.spdx_id : '',
        stars: r.stargazers_count,
        pushed: r.pushed_at,
        release: release?.tag_name || null,
        icon,
        order: settings.order ?? 100,
      };
    }),
  );
  return projects.sort((a, b) => a.order - b.order || b.stars - a.stars || b.pushed.localeCompare(a.pushed));
}

// ---- text helpers -----------------------------------------------------------

const WORDS = {
  ai: 'AI',
  mcp: 'MCP',
  quic: 'QUIC',
  mtls: 'mTLS',
  http: 'HTTP',
  tcp: 'TCP',
  api: 'API',
  ngrok: 'ngrok',
  frp: 'frp',
  jira: 'Jira',
  trello: 'Trello',
  cloudflare: 'Cloudflare',
  'self-hosted': 'Self-hosted',
};
// topics that say nothing on a card (language is shown anyway)
const SKIP = new Set(['selfhosted', 'rust', 'issues', 'typescript', 'javascript', 'go']);

function chipsFromTopics(topics) {
  return topics
    .filter((t) => !SKIP.has(t))
    .slice(0, 3)
    .map((t) => {
      if (WORDS[t]) return WORDS[t];
      const words = t.split('-').map((w) => WORDS[w] || w);
      const first = words[0];
      words[0] = first === first.toLowerCase() ? first[0].toUpperCase() + first.slice(1) : first;
      return words.join(' ');
    });
}

function wrap(text, width, maxLines) {
  const lines = [];
  let line = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if ((line + ' ' + word).trim().length > width && line) {
      lines.push(line);
      line = word;
    } else line = (line + ' ' + word).trim();
  }
  if (line) lines.push(line);
  if (lines.length > maxLines) {
    lines.length = maxLines;
    lines[maxLines - 1] = lines[maxLines - 1].replace(/\s*\S*$/, '') + ' …';
  }
  return lines;
}

const esc = (s) =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// inner markup of an svg, ids prefixed so several icons can share a file
const inner = (svg, prefix) =>
  svg
    .replace(/<\?xml[^>]*>/, '')
    .replace(/^[\s\S]*?<svg[^>]*>/, '')
    .replace(/<\/svg>\s*$/, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/id="([^"]+)"/g, `id="${prefix}-$1"`)
    .replace(/url\(#([^)]+)\)/g, `url(#${prefix}-$1)`)
    .replace(/href="#([^"]+)"/g, `href="#${prefix}-$1"`);

const viewBox = (svg) => svg.match(/viewBox="([^"]+)"/)?.[1] || '0 0 64 64';

// ---- card ---------------------------------------------------------------------

const FONT = `font-family="Inter, 'Segoe UI', system-ui, -apple-system, 'Helvetica Neue', Arial, sans-serif"`;
const MONO = `font-family="'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"`;

const THEMES = {
  dark: { panel: '#121218', border: '#26262e', text: '#FAFAFA', muted: '#A1A1AA', faint: '#71717A', accent: '#2E9EFF', glow: 0.19 },
  light: { panel: '#F7F7F9', border: '#E4E4E7', text: '#18181B', muted: '#52525B', faint: '#71717A', accent: '#0485F7', glow: 0.1 },
};

const LANGUAGE_COLORS = {
  Rust: '#DEA584',
  TypeScript: '#3178C6',
  JavaScript: '#F1E05A',
  Go: '#00ADD8',
  Python: '#3572A5',
  Shell: '#89E051',
};

function card(p, mode) {
  const t = THEMES[mode];
  const id = `${p.name.replace(/[^a-z0-9]/gi, '')}${mode}`;
  const W = 640;
  const H = 292;
  const icon = p.icon
    ? `<svg x="32" y="32" width="56" height="56" viewBox="${viewBox(p.icon)}">${inner(p.icon, `${id}-icon`)}</svg>`
    : `<rect x="32" y="32" width="56" height="56" rx="13" fill="${t.accent}"/>
  <text x="60" y="71" text-anchor="middle" ${FONT} font-size="28" font-weight="700" fill="#fff">${esc(p.name[0].toUpperCase())}</text>`;
  let cx = 32;
  const chips = p.topics
    .map((c) => {
      const w = Math.round(c.length * 7.7 + 26);
      const el = `<rect x="${cx}" y="196" width="${w}" height="30" rx="15" fill="${t.accent}" fill-opacity="0.1" stroke="${t.accent}" stroke-opacity="0.3"/>
  <text x="${cx + w / 2}" y="216" text-anchor="middle" ${FONT} font-size="13.5" font-weight="500" fill="${t.accent}">${esc(c)}</text>`;
      cx += w + 8;
      return cx > W - 32 ? '' : el;
    })
    .join('\n  ');
  const lines = wrap(p.description, 58, 2);
  const langColor = LANGUAGE_COLORS[p.language] || t.faint;
  const meta = [
    p.language &&
      `<circle cx="40" cy="269" r="6" fill="${langColor}"/>
  <text x="54" y="274" ${FONT} font-size="14" fill="${t.muted}">${esc(p.language)}</text>`,
    p.license && `<text x="${p.language ? 140 : 32}" y="274" ${FONT} font-size="14" fill="${t.faint}">${esc(p.license)}</text>`,
  ]
    .filter(Boolean)
    .join('\n  ');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(p.name)}: ${esc(p.description)}">
  <title>${esc(p.name)}</title>
  <defs>
    <radialGradient id="${id}-glow" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(${W} 0) scale(360 240)">
      <stop offset="0" stop-color="${t.accent}" stop-opacity="${t.glow}"/>
      <stop offset="1" stop-color="${t.accent}" stop-opacity="0"/>
    </radialGradient>
    <clipPath id="${id}-frame"><rect width="${W}" height="${H}" rx="20"/></clipPath>
  </defs>
  <g clip-path="url(#${id}-frame)">
    <rect width="${W}" height="${H}" fill="${t.panel}"/>
    <rect width="${W}" height="${H}" fill="url(#${id}-glow)"/>
  </g>
  <rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="19.5" fill="none" stroke="${t.border}"/>
  ${icon}
  <text x="104" y="60" ${FONT} font-size="30" font-weight="700" letter-spacing="-0.5" fill="${t.text}">${esc(p.name)}</text>
  <text x="104" y="84" ${MONO} font-size="13.5" fill="${t.faint}">github.com/${ORG}/${esc(p.name)}</text>
  ${lines.map((l, i) => `<text x="32" y="${132 + i * 26}" ${FONT} font-size="17" fill="${t.muted}">${esc(l)}</text>`).join('\n  ')}
  ${chips}
  <path d="M0 246H${W}" stroke="${t.border}"/>
  ${meta}
  <text x="${W - 32}" y="274" text-anchor="end" ${FONT} font-size="14" font-weight="600" fill="${t.accent}">View repository →</text>
</svg>
`;
}

// ---- README section -----------------------------------------------------------

const BADGE = 'style=flat-square&labelColor=0B0B0F&color=2E9EFF';

function cell(p) {
  const repo = `${ORG}/${p.name}`;
  const badges = [
    `<a href="${p.url}/stargazers"><img alt="Stars" src="https://img.shields.io/github/stars/${repo}?${BADGE}&logo=github"></a>`,
    p.release
      ? `<a href="${p.url}/releases"><img alt="Release" src="https://img.shields.io/github/v/release/${repo}?${BADGE}"></a>`
      : `<a href="${p.url}/commits/${p.branch}"><img alt="Last commit" src="https://img.shields.io/github/last-commit/${repo}?${BADGE}"></a>`,
    p.license &&
      `<a href="${p.url}/blob/${p.branch}/LICENSE"><img alt="${esc(p.license)}" src="https://img.shields.io/badge/license-${encodeURIComponent(p.license.replace(/-/g, '--'))}-2E9EFF?style=flat-square&labelColor=0B0B0F"></a>`,
  ].filter(Boolean);
  return `    <td width="50%" valign="top">
      <a href="${p.url}">
        <picture>
          <source media="(prefers-color-scheme: dark)" srcset="${RAW}/${p.name}-dark.svg">
          <source media="(prefers-color-scheme: light)" srcset="${RAW}/${p.name}-light.svg">
          <img alt="${esc(p.name)} – ${esc(p.description)}" src="${RAW}/${p.name}-dark.png" width="100%">
        </picture>
      </a>
      <p>
        ${badges.join('\n        ')}
      </p>
    </td>`;
}

function section(projects) {
  const rows = [];
  for (let i = 0; i < projects.length; i += 2) {
    rows.push(`  <tr>\n${projects.slice(i, i + 2).map(cell).join('\n')}\n  </tr>`);
  }
  return `${START}
<!-- Generated by scripts/generate-projects.mjs – edit the repositories (description, topics) or profile/projects.json instead. -->
<table>
${rows.join('\n')}
</table>
${END}`;
}

// ---- main ---------------------------------------------------------------------

const projects = await loadProjects();
rmSync(ASSETS, { recursive: true, force: true });
mkdirSync(ASSETS, { recursive: true });
for (const p of projects) {
  for (const mode of Object.keys(THEMES)) {
    const svg = card(p, mode).replace(/\d+\.\d{3,}/g, (m) => String(+(+m).toFixed(2)));
    writeFileSync(join(ASSETS, `${p.name}-${mode}.svg`), svg);
    // PNG at 2x for the mobile app (sharp is installed by the workflow).
    await sharp(Buffer.from(svg), { density: 144 })
      .png({ compressionLevel: 9 })
      .toFile(join(ASSETS, `${p.name}-${mode}.png`));
  }
}
const readme = readFileSync(README, 'utf8');
const a = readme.indexOf(START);
const b = readme.indexOf(END);
if (a < 0 || b < a) throw new Error(`profile/README.md needs the ${START} and ${END} markers`);
writeFileSync(README, readme.slice(0, a) + section(projects) + readme.slice(b + END.length));
console.log(`${projects.length} projects: ${projects.map((p) => p.name).join(', ')}`);
console.log(readdirSync(ASSETS).join(', '));
