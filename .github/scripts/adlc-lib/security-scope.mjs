// Does a story need the security gate? Reads "Security Review" in project-config.md, the story's
// labels in context.md and the change set. Unlike the review change set, deletions count: removing
// a guard is a security change.

import { matchesAny, readFullChanges, resolveBase } from './changed-files.mjs';

export const SECURITY_DEFAULTS = { mode: 'auto', paths: [], label: 'security' };
const MODES = ['auto', 'always', 'off'];

/** The settings of the "## Security Review" section. A missing section or line means the default,
 * so projects generated before the section existed still get the label trigger. */
export function parseSecurityConfig(markdown) {
  const config = { ...SECURITY_DEFAULTS };
  const lines = (markdown ?? '').replace(/<!--[\s\S]*?-->/g, '').split(/\r?\n/);
  const start = lines.findIndex((line) => /^##\s+Security Review\s*$/i.test(line));
  if (start === -1) return config;
  const quoted = (text) => [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1].trim());
  let inPaths = false;
  for (const line of lines.slice(start + 1)) {
    if (/^##\s/.test(line)) break;
    const setting = /^[-*]\s+\*\*(Mode|Sensitive paths|Label)\*\*\s*:(.*)$/i.exec(line);
    if (setting) {
      const name = setting[1].toLowerCase();
      const value = quoted(setting[2])[0] ?? setting[2].trim();
      inPaths = name === 'sensitive paths';
      if (name === 'mode') config.mode = value.toLowerCase();
      else if (name === 'label') config.label = value || config.label;
      else config.paths = quoted(setting[2]);
    } else if (inPaths && /^\s+[-*]\s/.test(line)) {
      config.paths = [...config.paths, ...quoted(line)];
    } else if (line.trim()) {
      inPaths = false;
    }
  }
  if (!MODES.includes(config.mode)) throw new Error(`Security Review "Mode" in project-config.md must be ${MODES.join(', ')}; got "${config.mode}".`);
  return config;
}

/** The labels tracker.mjs fetch wrote on the third line of context.md. */
export function storyLabels(contextMd) {
  const meta = (contextMd ?? '').split(/\r?\n/)[2] ?? '';
  const tags = meta.split(' | ').find((part) => part.startsWith('Tags: '));
  return tags ? tags.slice('Tags: '.length).split(', ').map((tag) => tag.trim()) : [];
}

/** @returns {{ run: boolean, reason: string } | null} null when only the labels could say yes and
 * they are unknown (no context.md). */
export function decideSecurityReview(config, { files, contextMd }) {
  if (config.mode === 'off') return { run: false, reason: 'mode off' };
  if (config.mode === 'always') return { run: true, reason: 'mode always' };
  const hit = files.find((file) => matchesAny(config.paths, file));
  if (hit) return { run: true, reason: `sensitive path ${hit}` };
  if (contextMd === null) return null;
  const label = config.label.toLowerCase();
  if (storyLabels(contextMd).some((tag) => tag.toLowerCase() === label)) return { run: true, reason: `label ${config.label}` };
  return { run: false, reason: `no sensitive path and no ${config.label} label` };
}

/** The story's whole change against the base branch, removed lines included: see readFullChanges. */
export async function readSecurityChanges(exec, { diffPath, base = 'main' }) {
  const { ref, mergeBase } = await resolveBase(exec, base);
  if (!ref) throw new Error(`Cannot find the base branch ${base}; run git fetch origin.`);
  return (await readFullChanges(exec, { mergeBase, diffPath })).map(({ file }) => file);
}
