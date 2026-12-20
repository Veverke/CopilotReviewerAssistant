import * as vscode from 'vscode';
import type { OpenPr, PrFilterMode } from './githubApi';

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
  /** Start with draft PRs hidden. Defaults to false (drafts are listed). */
  hideDrafts?: boolean;
  /**
   * Author/assignee scope the picker opens with. Defaults to `'all'`.
   * `'created'`, `'assigned'` and `'both'` only match when `currentUser` is set.
   */
  filterMode?: PrFilterMode;
  /** Login of the signed-in GitHub user, used by the scoped filter modes. */
  currentUser?: string;
}

/** QuickPick row: either a PR (with coordinates) or one of the toggle rows. */
interface PrQuickPickItem extends vscode.QuickPickItem {
  coordinates?: PrCoordinates;
  /** Set on the row that shows/hides draft PRs. */
  toggleDrafts?: boolean;
  /** Set on the row that switches between the configured scope and all PRs. */
  toggleScope?: boolean;
}

/** Returns true when `pr` belongs to the given author/assignee scope. */
function matchesScope(pr: OpenPr, filterMode: PrFilterMode, currentUser?: string): boolean {
  if (filterMode === 'all' || !currentUser) { return true; }
  const isAuthor = pr.author === currentUser;
  const isAssignee = (pr.assignees ?? []).includes(currentUser);
  if (filterMode === 'created') { return isAuthor; }
  if (filterMode === 'assigned') { return isAssignee; }
  return isAuthor || isAssignee;
}

/** Human-readable name of a scoped filter mode, used by the toggle row. */
function describeScope(filterMode: PrFilterMode): string {
  if (filterMode === 'assigned') { return 'assigned PRs'; }
  if (filterMode === 'both') { return 'my PRs (authored or assigned)'; }
  return 'my PRs';
}

/** "1 PR" / "7 PRs" — keeps the picker descriptions grammatical. */
function pluralPrs(count: number): string {
  return count === 1 ? '1 PR' : `${count} PRs`;
}

/** "1 draft PR" / "4 draft PRs" — used by the drafts toggle row. */
function pluralDraftPrs(count: number): string {
  return count === 1 ? '1 draft PR' : `${count} draft PRs`;
}

/**
 * Builds the QuickPick rows: the optional drafts toggle, the optional
 * author/assignee scope toggle, then the PRs themselves. The repo prefix is
 * only added when the visible PRs span multiple repositories.
 */
function buildPrQuickPickItems(
  prs: OpenPr[],
  hideDrafts: boolean,
  filterMode: PrFilterMode,
  currentUser: string | undefined,
  defaultFilterMode: PrFilterMode,
): PrQuickPickItem[] {
  const items: PrQuickPickItem[] = [];

  const scoped = prs.filter((pr) => matchesScope(pr, filterMode, currentUser));
  const outOfScopeCount = prs.length - scoped.length;
  const draftCount = scoped.filter((pr) => pr.isDraft).length;

  if (draftCount > 0) {
    const draftLabel = pluralDraftPrs(draftCount);
    items.push({
      label: hideDrafts ? '$(eye) Show drafts' : '$(eye-closed) Hide drafts',
      description: hideDrafts ? `${draftLabel} hidden` : `${draftLabel} shown`,
      toggleDrafts: true,
    });
  }

  // The scope toggle only exists when the configured scope narrows the list.
  if (defaultFilterMode !== 'all' && currentUser) {
    if (filterMode === 'all') {
      const matchingCount = prs.filter((pr) => matchesScope(pr, defaultFilterMode, currentUser)).length;
      items.push({
        label: `$(filter) Show only ${describeScope(defaultFilterMode)}`,
        description: `${matchingCount} of ${prs.length}`,
        toggleScope: true,
      });
    } else {
      items.push({
        label: '$(list-unordered) Show all open PRs',
        description: `${pluralPrs(outOfScopeCount)} hidden`,
        toggleScope: true,
      });
    }
  }

  const visiblePrs = hideDrafts ? scoped.filter((pr) => !pr.isDraft) : scoped;
  const distinctRepos = new Set(scoped.map((pr) => `${pr.owner}/${pr.repo}`));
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
 * The picker opens with the configured author/assignee scope — `'all'` unless
 * the caller passes `filterMode`. When that scope hides PRs, the first rows
 * offer to widen the list to every open PR (and back again); when drafts exist,
 * a row hides/shows them. Both toggles re-open the picker without re-fetching.
 * Falls back to manual URL entry when no PRs were found at all.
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

  const defaultFilterMode: PrFilterMode = options.filterMode ?? 'all';
  const currentUser = options.currentUser;
  let filterMode: PrFilterMode = defaultFilterMode;
  let hideDrafts = options.hideDrafts ?? false;

  for (;;) {
    const items = buildPrQuickPickItems(prs, hideDrafts, filterMode, currentUser, defaultFilterMode);
    const picked = await vscode.window.showQuickPick(items, {
      title: 'Copilot Reviewer Assistant — Select a Pull Request',
      placeHolder: defaultFilterMode !== 'all'
        ? `Select an open PR — showing ${describeScope(defaultFilterMode)}; the first rows show all PRs or hide drafts`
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

    if (picked.toggleScope) {
      filterMode = filterMode === 'all' ? defaultFilterMode : 'all';
      continue;
    }

    return picked.coordinates;
  }
}
