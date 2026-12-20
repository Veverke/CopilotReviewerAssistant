import * as vscode from 'vscode';
import type { OpenPr } from './githubApi';

export interface PrCoordinates {
  owner: string;
  repo: string;
  pullNumber: number;
}

const PR_URL_PATTERN = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/;

export async function promptForPrUrl(): Promise<string | undefined> {
  const config = vscode.workspace.getConfiguration('copilotReviewer');
  const preFill: boolean = config.get<boolean>('preFillFromClipboard') ?? false;

  let clipValue: string | undefined;
  if (preFill) {
    const clip = await vscode.env.clipboard.readText();
    clipValue = PR_URL_PATTERN.test(clip.trim()) ? clip.trim() : undefined;
  }

  return vscode.window.showInputBox({
    title: 'Copilot Reviewer Assistant',
    prompt: 'Enter the GitHub Pull Request URL',
    placeHolder: 'https://github.com/owner/repo/pull/123',
    ignoreFocusOut: true,
    value: clipValue,
  });
}

export function parsePrUrl(url: string): PrCoordinates {
  const match = url.trim().match(PR_URL_PATTERN);
  if (!match) {
    throw new Error(`Invalid GitHub PR URL: "${url}". Expected format: https://github.com/owner/repo/pull/123`);
  }
  const pullNumber = parseInt(match[3], 10);
  if (pullNumber <= 0 || pullNumber > 2_147_483_647) {
    throw new Error(`Invalid pull request number: ${match[3]}. Must be between 1 and 2147483647.`);
  }
  return { owner: match[1], repo: match[2], pullNumber };
}

export interface PickFromOpenPrsOptions {
  /** Start with draft PRs hidden. Defaults to false (every PR is listed). */
  hideDrafts?: boolean;
}

/** QuickPick row: either a PR (with coordinates) or the drafts toggle. */
interface PrQuickPickItem extends vscode.QuickPickItem {
  coordinates?: PrCoordinates;
  /** Set on the row that shows/hides draft PRs. */
  toggleDrafts?: boolean;
}

/**
 * Builds the QuickPick rows: an optional drafts toggle followed by the PRs.
 * The repo prefix is only added when the PRs span multiple repositories.
 */
function buildPrQuickPickItems(
  prs: OpenPr[],
  hideDrafts: boolean,
  draftCount: number,
): PrQuickPickItem[] {
  const items: PrQuickPickItem[] = [];

  if (draftCount > 0) {
    const draftLabel = draftCount === 1 ? '1 draft PR' : `${draftCount} draft PRs`;
    items.push({
      label: hideDrafts ? '$(eye) Show drafts' : '$(eye-closed) Hide drafts',
      description: hideDrafts ? `${draftLabel} hidden` : `${draftLabel} shown`,
      toggleDrafts: true,
    });
  }

  const visiblePrs = hideDrafts ? prs.filter((pr) => !pr.isDraft) : prs;
  const distinctRepos = new Set(prs.map((pr) => `${pr.owner}/${pr.repo}`));
  const multiRepo = distinctRepos.size > 1;

  for (const pr of visiblePrs) {
    items.push({
      label: multiRepo
        ? `${pr.owner}/${pr.repo} #${pr.pullNumber} — ${pr.title}`
        : `#${pr.pullNumber} — ${pr.title}`,
      description: pr.isDraft ? 'Draft' : undefined,
      coordinates: { owner: pr.owner, repo: pr.repo, pullNumber: pr.pullNumber },
    });
  }

  return items;
}

/**
 * Lets the user pick one of the open PRs.
 *
 * Every PR is listed (drafts included). When drafts exist, the first row is a
 * toggle that hides/shows them without re-fetching; picking it re-opens the
 * picker with the new filter. Falls back to manual URL entry when no PRs were
 * found.
 */
export async function pickFromOpenPrs(
  prs: OpenPr[],
  options: PickFromOpenPrsOptions = {},
): Promise<PrCoordinates | undefined> {
  if (prs.length === 0) {
    // No open PRs found — fall back to manual URL entry
    const rawUrl = await promptForPrUrl();
    if (rawUrl === undefined) {
      return undefined;
    }
    return parsePrUrl(rawUrl);
  }

  const draftCount = prs.filter((pr) => pr.isDraft).length;
  let hideDrafts = options.hideDrafts ?? false;

  for (;;) {
    const items = buildPrQuickPickItems(prs, hideDrafts, draftCount);
    const picked = await vscode.window.showQuickPick(items, {
      title: 'Copilot Reviewer Assistant — Select a Pull Request',
      placeHolder: draftCount > 0
        ? 'Select an open PR — use the first row to show or hide drafts'
        : 'Select an open PR to load Copilot review recommendations',
      ignoreFocusOut: true,
    });

    if (!picked) {
      return undefined;
    }

    if (picked.toggleDrafts) {
      hideDrafts = !hideDrafts;
      continue;
    }

    return picked.coordinates;
  }
}
