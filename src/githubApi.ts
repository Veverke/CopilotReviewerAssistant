export type CopilotSeverity = 'low' | 'medium' | 'high';

export interface ReviewComment {
  id: number;
  path: string;
  line: number;
  body: string;
  diffHunk: string;
  htmlUrl: string;
  reviewer: string;
  userReplies?: string[];
  /** ISO timestamp of when the comment was created (GitHub `created_at`). */
  createdAt?: string;
  /** Id of the pull request review this comment belongs to (`pull_request_review_id`). */
  reviewId?: number;
  /** Short title parsed from the comment body or from its parent review body. */
  title?: string;
  /** Severity reported by GitHub Copilot (`copilot_code_review_severity`), when present. */
  copilotSeverity?: CopilotSeverity;
}

export interface PrMetadata {
  title: string;
  assignee: string | null;
  filesChangedCount: number;
}


interface GitHubPrComment {
  id: number;
  path: string;
  line: number | null;
  original_line: number | null;
  position: number | null;
  in_reply_to_id?: number | null;
  pull_request_review_id?: number | null;
  subject_type?: string;
  body: string;
  diff_hunk: string;
  html_url: string;
  created_at?: string;
  is_copilot_code_review?: boolean;
  copilot_code_review_severity?: string | null;
  user: {
    login: string;
  } | null;
}

const COPILOT_BOT_LOGIN = 'copilot-pull-request-reviewer[bot]';

// Known Copilot bot login names.
// See https://docs.github.com/en/copilot for the authoritative list of GitHub Copilot bot accounts.
const COPILOT_BOT_LOGINS = new Set([
  'copilot-pull-request-reviewer[bot]',
  'github-copilot[bot]',
  'copilot[bot]',
  'Copilot',
  'copilot',
]);

/**
 * Returns true if `login` is a known Copilot bot account or appears in the
 * user-supplied `additionalLogins` list. The broad regex fallback has been
 * intentionally removed to prevent trust-bypass via accounts like "mycopilot".
 */
function isCopilotBot(login: string, additionalLogins: readonly string[] = []): boolean {
  if (COPILOT_BOT_LOGINS.has(login)) {
    return true;
  }
  // Check user-configured additional bot logins (explicit allowlist only — no regex)
  return additionalLogins.includes(login);
}

/**
 * Returns a human-readable display name for a reviewer login.
 * Known Copilot bot accounts are shown as "Copilot"; other bot accounts have
 * the "[bot]" suffix replaced with " (bot)".
 */
export function reviewerDisplayName(login: string): string {
  if (COPILOT_BOT_LOGINS.has(login)) { return 'Copilot'; }
  return login.replace('[bot]', ' (bot)').replace(/ \(bot\)$/, ' (bot)').trim();
}

// ─── Review titles & Copilot severity ─────────────────────────────────────────

/**
 * Headings/labels Copilot uses as structural markers rather than as a review
 * title. They are skipped while looking for a title so a generic
 * "## Pull request overview" header is never shown as a title.
 */
const GENERIC_TITLE_LABELS = new Set([
  'pull request overview',
  'pr overview',
  'overview',
  'summary',
  'review summary',
  'review details',
  'reviewed changes',
  'changes',
  'details',
]);

/** A markdown heading is only treated as a title when it is reasonably short. */
const MAX_TITLE_LENGTH = 120;
/** A plain (non-heading) first line is only treated as a title when it is short. */
const MAX_PLAIN_TITLE_LENGTH = 80;

/** Normalises a markdown title fragment into plain text. */
function normaliseTitleText(raw: string): string {
  return raw
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1') // [text](url) → text
    .replace(/[*_`~]/g, '')                  // emphasis / inline-code markers
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.;:,]+$/, '')
    .trim();
}

/** Removes leading blank lines and leading HTML comment blocks. */
function stripLeadingNoise(text: string): string {
  let rest = text.replace(/\r\n/g, '\n');
  for (;;) {
    rest = rest.replace(/^[ \t]*\n+/, '');
    if (!rest.startsWith('<!--')) { return rest; }
    const end = rest.indexOf('-->');
    if (end === -1) { return ''; }
    rest = rest.slice(end + 3);
  }
}

export interface LeadingTitle {
  /** The parsed title, when the text starts with a title-like line. */
  title?: string;
  /** The text with the title line (and everything before it) removed. */
  body: string;
}

/**
 * Extracts a leading markdown title from `text`.
 *
 * A title is either the first markdown heading (`#`…`######`) or the first
 * bold-only line (`**Like this**`). Generic labels such as
 * "Pull request overview" are skipped. When `allowPlainLine` is true a short,
 * punctuation-free first line is also accepted as a title — Copilot review
 * bodies sometimes lead with a bare title line instead of a heading.
 *
 * The returned `body` no longer contains the title line.
 */
function scanLeadingTitle(text: string, allowPlainLine: boolean): LeadingTitle {
  const original = text ?? '';
  const lines = stripLeadingNoise(original).split('\n');

  let index = 0;
  while (index < lines.length && !lines[index].trim()) { index++; }

  let scanned = 0;
  while (index < lines.length && scanned < 5) {
    const line = lines[index].trim();
    const heading = /^#{1,6}\s+(.+?)\s*#*$/.exec(line);
    const boldOnly = /^\*\*(.+)\*\*$/.exec(line);
    const rawTitle = heading ? heading[1] : boldOnly ? boldOnly[1] : undefined;
    if (!rawTitle) { break; }

    const title = normaliseTitleText(rawTitle);
    if (title.length > 0 && title.length <= MAX_TITLE_LENGTH && !GENERIC_TITLE_LABELS.has(title.toLowerCase())) {
      const body = lines.slice(index + 1).join('\n').replace(/^(?:[ \t]*\n)+/, '');
      return { title, body };
    }

    // Generic label — keep looking past it.
    index++;
    while (index < lines.length && !lines[index].trim()) { index++; }
    scanned++;
  }

  if (allowPlainLine) {
    const candidate = (lines[index] ?? '').trim();
    const isListOrQuote = /^(?:[-*+|>]|\d+\.)\s/.test(candidate);
    if (
      candidate.length > 0 &&
      candidate.length <= MAX_PLAIN_TITLE_LENGTH &&
      !candidate.startsWith('#') &&
      !isListOrQuote &&
      !/[.:;,!?]$/.test(candidate) &&
      !GENERIC_TITLE_LABELS.has(candidate.toLowerCase())
    ) {
      const title = normaliseTitleText(candidate);
      if (title.length > 0 && title.length <= MAX_PLAIN_TITLE_LENGTH) {
        const body = lines.slice(index + 1).join('\n').replace(/^(?:[ \t]*\n)+/, '');
        return { title, body };
      }
    }
  }

  return { body: original };
}

/**
 * Extracts a title from the top of a review comment body. The returned body has
 * the title line removed so it is not displayed twice.
 */
export function extractLeadingTitle(text: string): LeadingTitle {
  return scanLeadingTitle(text, false);
}

/**
 * Returns the title of a pull request review body, or undefined when the review
 * has no meaningful leading title (for example it starts with
 * "## Pull request overview"). The body is never modified.
 */
export function extractReviewTitle(body: string | null | undefined): string | undefined {
  return scanLeadingTitle(body ?? '', true).title;
}

/**
 * Maps GitHub's `copilot_code_review_severity` value ("low", "medium", "high")
 * to a {@link CopilotSeverity}. Unknown/empty values return undefined so the
 * local heuristic can be used instead.
 */
export function parseCopilotSeverity(value: string | null | undefined): CopilotSeverity | undefined {
  const normalised = (value ?? '').trim().toLowerCase();
  return normalised === 'low' || normalised === 'medium' || normalised === 'high' ? normalised : undefined;
}

async function fetchUserDisplayNames(
  token: string,
  logins: string[],
): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  await Promise.allSettled(
    logins.map(async (login) => {
      const resp = await fetch(`https://api.github.com/users/${encodeURIComponent(login)}`, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' },
      });
      if (resp.ok) {
        const data = await resp.json() as { login: string; name?: string | null };
        map.set(login, data.name?.trim() || login);
      }
    }),
  );
  return map;
}

async function fetchWithRetry(url: string, options: RequestInit): Promise<Response> {
  const doFetch = (): Promise<Response> => fetch(url, options);
  try {
    return await doFetch();
  } catch {
    await new Promise<void>((resolve) => setTimeout(resolve, 1000));
    return doFetch();
  }
}

async function fetchPage(
  token: string,
  owner: string,
  repo: string,
  pullNumber: number,
  page: number
): Promise<GitHubPrComment[]> {
  const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${pullNumber}/comments?per_page=100&page=${page}`;

  let response: Response;
  try {
    response = await fetchWithRetry(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
    });
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`Network error while contacting GitHub: ${detail}`);
  }

  if (response.status === 401) {
    throw new Error('GitHub authentication failed. Please sign in again.');
  }

  if (response.status === 403) {
    const remaining = response.headers.get('X-RateLimit-Remaining');
    if (remaining === '0') {
      const reset = response.headers.get('X-RateLimit-Reset');
      const resetTime = reset
        ? new Date(parseInt(reset, 10) * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        : 'unknown';
      throw new Error(`GitHub rate limit reached. Resets at ${resetTime}.`);
    }
    throw new Error('Access denied. Ensure your GitHub account has access to this repository.');
  }

  if (response.status === 404) {
    throw new Error('PR not found: check the URL and that you have access to the repository.');
  }

  if (response.status === 429) {
    const reset = response.headers.get('X-RateLimit-Reset');
    const resetTime = reset
      ? new Date(parseInt(reset, 10) * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      : 'unknown';
    throw new Error(`GitHub rate limit reached. Resets at ${resetTime}.`);
  }

  if (!response.ok) {
    throw new Error(`GitHub API error: ${response.status} ${response.statusText}`);
  }

  return response.json() as Promise<GitHubPrComment[]>;
}

export async function fetchCopilotComments(
  token: string,
  owner: string,
  repo: string,
  pullNumber: number,
  outputChannel?: { appendLine(value: string): void },
  additionalBotLogins?: readonly string[]
): Promise<{ comments: ReviewComment[]; outdatedCount: number }> {
  const resolvedIds = await fetchResolvedCommentIds(token, owner, repo, pullNumber, outputChannel);

  const all: ReviewComment[] = [];
  let page = 1;
  let totalSeen = 0;
  let outdatedCount = 0;

  // Phase 1: collect all raw comments across pages
  const allRawItems: GitHubPrComment[] = [];
  while (true) {
    const items = await fetchPage(token, owner, repo, pullNumber, page);
    allRawItems.push(...items);
    if (items.length < 100) {
      break;
    }
    page++;
  }
  totalSeen = allRawItems.length;

  // Phase 2: build a map of user (non-bot) replies keyed by parent comment id
  const userReplyMap = new Map<number, string[]>();
  for (const c of allRawItems) {
    if (c.in_reply_to_id != null && !isCopilotBot(c.user?.login ?? '', additionalBotLogins ?? [])) {
      const existing = userReplyMap.get(c.in_reply_to_id) ?? [];
      existing.push(c.body ?? '');
      userReplyMap.set(c.in_reply_to_id, existing);
    }
  }

  // Phase 3: process top-level comments and attach collected user replies
  for (const c of allRawItems) {
    if (c.subject_type === 'line' && c.position === null) {
      outdatedCount++;
      outputChannel?.appendLine(`[githubApi] skipped outdated comment id=${c.id}`);
      continue;
    }
    if (c.in_reply_to_id != null) {
      outputChannel?.appendLine(`[githubApi] skipped reply comment id=${c.id} (reply to ${c.in_reply_to_id})`);
      continue;
    }
    if (resolvedIds.has(c.id)) {
      outputChannel?.appendLine(`[githubApi] skipped resolved comment id=${c.id}`);
      continue;
    }
    outputChannel?.appendLine(`[githubApi] id=${c.id} reviewer=${c.user?.login ?? '(unknown)'} path="${c.path}"`);
    const parsed = extractLeadingTitle(c.body ?? '');
    const severity = parseCopilotSeverity(c.copilot_code_review_severity);
    const userReplies = userReplyMap.get(c.id);
    all.push({
      id: c.id,
      path: c.path ?? '',
      line: c.line ?? c.original_line ?? 0,
      body: parsed.body,
      diffHunk: c.diff_hunk ?? '',
      htmlUrl: c.html_url,
      reviewer: c.user?.login ?? '',
      ...(parsed.title ? { title: parsed.title } : {}),
      ...(c.created_at ? { createdAt: c.created_at } : {}),
      ...(typeof c.pull_request_review_id === 'number' ? { reviewId: c.pull_request_review_id } : {}),
      ...(severity ? { copilotSeverity: severity } : {}),
      ...(userReplies && userReplies.length > 0 ? { userReplies } : {}),
    });
  }

  outputChannel?.appendLine(`[githubApi] total inline comments: ${totalSeen}, returned: ${all.length}, outdated skipped: ${outdatedCount}`);

  // Resolve display names for non-bot reviewers in parallel.
  // Bots already have a fixed display name from reviewerDisplayName().
  const uniqueHumanLogins = [...new Set(
    all.map((c) => c.reviewer).filter((login) => login && !COPILOT_BOT_LOGINS.has(login) && !login.endsWith('[bot]'))
  )];
  const displayNames = await fetchUserDisplayNames(token, uniqueHumanLogins);
  for (const c of all) {
    if (displayNames.has(c.reviewer)) {
      c.reviewer = displayNames.get(c.reviewer)!;
    }
  }

  return { comments: all, outdatedCount };
}

// ─── Fetch PR details (state + metadata in one request) ──────────────────────

interface GitHubPrApiResponse {
  state: string;
  merged: boolean;
  title: string;
  assignees: Array<{ login: string }>;
  changed_files: number;
  head: { ref: string };
}

export interface PrDetails extends PrMetadata {
  state: string;
  merged: boolean;
  headBranch: string;
}

/**
 * Fetches PR state and metadata in a single HTTP request, reducing token exposure
 * from the duplicate calls previously made by fetchPrState and fetchPrMetadata.
 */
export async function fetchPrDetails(
  token: string,
  owner: string,
  repo: string,
  pullNumber: number
): Promise<PrDetails> {
  const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${pullNumber}`;
  let response: Response;
  try {
    response = await fetchWithRetry(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
    });
  } catch {
    return { state: 'unknown', merged: false, title: '', assignee: null, filesChangedCount: 0, headBranch: '' };
  }
  if (!response.ok) {
    return { state: 'unknown', merged: false, title: '', assignee: null, filesChangedCount: 0, headBranch: '' };
  }
  const data = await response.json() as GitHubPrApiResponse;
  return {
    state: data.state ?? 'unknown',
    merged: data.merged ?? false,
    title: data.title ?? '',
    assignee: data.assignees?.[0]?.login ?? null,
    filesChangedCount: data.changed_files ?? 0,
    headBranch: data.head?.ref ?? '',
  };
}

/** Thin wrapper kept for backward compatibility with existing tests. */
export async function fetchPrState(
  token: string,
  owner: string,
  repo: string,
  pullNumber: number
): Promise<{ state: string; merged: boolean }> {
  const details = await fetchPrDetails(token, owner, repo, pullNumber);
  return { state: details.state, merged: details.merged };
}

// ─── List open pull requests ───────────────────────────────────────────────────

/**
 * Author/assignee filter for the PR picker.
 * `all` lists every open PR, drafts included. The `copilotReviewer.prFilter`
 * setting defaults to `created` so the picker starts with your own PRs.
 */
export type PrFilterMode = 'all' | 'both' | 'created' | 'assigned';

export interface OpenPr {
  owner: string;
  repo: string;
  pullNumber: number;
  title: string;
  htmlUrl: string;
  /** True when the pull request is a GitHub draft (`draft: true`). */
  isDraft?: boolean;
  /** Login of the PR author (`user.login`), used by the picker's scope filter. */
  author?: string;
  /** Logins of the users assigned to the PR, used by the picker's scope filter. */
  assignees?: string[];
}

interface GitHubPrListItem {
  number: number;
  title: string;
  html_url: string;
  draft?: boolean;
  assignees: Array<{ login: string }>;
  user: { login: string };
}

export async function fetchCurrentUser(token: string): Promise<string | null> {
  const url = 'https://api.github.com/user';
  try {
    const response = await fetchWithRetry(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
    });
    if (!response.ok) { return null; }
    const data = await response.json() as { login: string };
    return data.login ?? null;
  } catch {
    return null;
  }
}

/**
 * Fetches every open pull request of a repository.
 *
 * The list endpoint is paginated (100 PRs per page) and every page is followed,
 * so a busy repository returns *all* of its open PRs. Drafts are included, and
 * each entry keeps its author/assignee logins so the PR picker can narrow the
 * list to the signed-in user without a second request. `filterMode: 'all'`
 * (the default) skips the author/assignee filter entirely; `'created'`,
 * `'assigned'` and `'both'` keep the historical behaviour.
 */
export async function fetchOpenPullRequests(
  token: string,
  owner: string,
  repo: string,
  currentUser?: string,
  filterMode: PrFilterMode = 'all'
): Promise<OpenPr[]> {
  const items: GitHubPrListItem[] = [];
  let page = 1;

  for (;;) {
    // Page 1 keeps the bare URL (no `page` param) for backwards compatibility.
    const pageParam = page === 1 ? '' : `&page=${page}`;
    const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls?state=open&per_page=100${pageParam}`;

    let response: Response;
    try {
      response = await fetchWithRetry(url, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
        },
      });
    } catch (err: unknown) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new Error(`Network error while contacting GitHub: ${detail}`);
    }

    if (response.status === 401) {
      throw new Error('GitHub authentication failed. Please sign in again.');
    }
    if (response.status === 403) {
      throw new Error('Access denied. Ensure your GitHub account has access to this repository.');
    }
    if (response.status === 404) {
      throw new Error('Repository not found: check the owner/repo in your extension settings and ensure your token has access.');
    }
    if (!response.ok) {
      throw new Error(`GitHub API error: ${response.status} ${response.statusText}`);
    }

    const batch = await response.json() as GitHubPrListItem[];
    items.push(...batch);
    if (batch.length < 100) { break; }
    page++;
  }

  const filtered = currentUser && filterMode !== 'all'
    ? items.filter((pr) => {
        if (filterMode === 'created') { return pr.user?.login === currentUser; }
        if (filterMode === 'assigned') { return pr.assignees?.some((a) => a.login === currentUser) ?? false; }
        return pr.user?.login === currentUser || (pr.assignees?.some((a) => a.login === currentUser) ?? false);
      })
    : items;

  return filtered.map((pr) => ({
    owner,
    repo,
    pullNumber: pr.number,
    title: pr.title,
    htmlUrl: pr.html_url,
    isDraft: pr.draft === true,
    author: pr.user?.login,
    assignees: (pr.assignees ?? []).map((assignee) => assignee.login),
  }));
}

// ─── Check for open Copilot reviews ─────────────────────────────────────────────

interface GitHubReviewItem {
  id?: number;
  user: { login: string };
  state: string;
  body?: string | null;
  submitted_at?: string;
}

/**
 * Returns true if the PR has at least one non-dismissed Copilot review
 * (state is CHANGES_REQUESTED or COMMENTED). Returns false on any error so the
 * PR is silently excluded rather than crashing the list.
 */
export async function fetchHasCopilotReview(
  token: string,
  owner: string,
  repo: string,
  pullNumber: number,
  additionalBotLogins: readonly string[] = []
): Promise<boolean> {
  const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${pullNumber}/reviews?per_page=100`;
  try {
    const response = await fetchWithRetry(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
    });
    if (!response.ok) { return false; }
    const reviews = await response.json() as GitHubReviewItem[];
    return reviews.some(
      (r) =>
        isCopilotBot(r.user.login, additionalBotLogins) &&
        (r.state === 'CHANGES_REQUESTED' || r.state === 'COMMENTED')
    );
  } catch {
    return false;
  }
}

// ─── Copilot review titles ────────────────────────────────────────────────────

/**
 * Fetches the Copilot reviews of a PR and maps each review id to the title
 * parsed from its body (when the body carries a title).
 *
 * Inline review comments reference their review through `pull_request_review_id`;
 * the caller can therefore attach a review title to every comment of that
 * review. Fails open (returns an empty map) so a missing title never prevents
 * the comments from being shown.
 */
export async function fetchCopilotReviewTitles(
  token: string,
  owner: string,
  repo: string,
  pullNumber: number,
  additionalBotLogins: readonly string[] = [],
  outputChannel?: { appendLine(value: string): void }
): Promise<Map<number, string>> {
  const titles = new Map<number, string>();
  const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${pullNumber}/reviews?per_page=100`;

  let response: Response;
  try {
    response = await fetchWithRetry(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
    });
  } catch {
    outputChannel?.appendLine('[githubApi] fetchCopilotReviewTitles: network error, skipping review titles');
    return titles;
  }

  if (!response.ok) {
    outputChannel?.appendLine(`[githubApi] fetchCopilotReviewTitles: HTTP ${response.status}, skipping review titles`);
    return titles;
  }

  let reviews: GitHubReviewItem[];
  try {
    reviews = await response.json() as GitHubReviewItem[];
  } catch {
    outputChannel?.appendLine('[githubApi] fetchCopilotReviewTitles: invalid JSON, skipping review titles');
    return titles;
  }

  for (const review of reviews) {
    if (typeof review.id !== 'number') { continue; }
    if (!isCopilotBot(review.user?.login ?? '', additionalBotLogins)) { continue; }
    const title = extractReviewTitle(review.body);
    if (title) { titles.set(review.id, title); }
  }

  outputChannel?.appendLine(`[githubApi] fetchCopilotReviewTitles: ${titles.size} title(s) found across ${reviews.length} review(s)`);
  return titles;
}

/**
 * Attaches a review-level title to every comment that belongs to that review
 * and does not already carry its own title. Mutates `comments` in place.
 *
 * Comment-level titles (parsed from the comment body) always win over the
 * title of the parent review.
 */
export function attachReviewTitles(
  comments: ReviewComment[],
  reviewTitles: ReadonlyMap<number, string>
): void {
  for (const comment of comments) {
    if (comment.title || comment.reviewId === undefined) { continue; }
    const reviewTitle = reviewTitles.get(comment.reviewId);
    if (reviewTitle) { comment.title = reviewTitle; }
  }
}

// ─── Reply to a PR review comment ─────────────────────────────────────────────

export async function postReplyComment(
  token: string,
  owner: string,
  repo: string,
  pullNumber: number,
  commentId: number,
  body: string
): Promise<void> {
  const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${pullNumber}/comments/${commentId}/replies`;

  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
      body: JSON.stringify({ body }),
    });
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`Network error posting reply comment: ${detail}`);
  }

  if (!response.ok) {
    throw new Error(`Failed to post reply comment: ${response.status} ${response.statusText}`);
  }
}

// ─── Resolve a PR review thread via GraphQL ───────────────────────────────────

interface ReviewThreadNode {
  id: string;
  isResolved: boolean;
  comments: { nodes: Array<{ databaseId: number }> };
}

interface GraphQLThreadsResponse {
  data?: {
    repository?: {
      pullRequest?: {
        reviewThreads?: { nodes: ReviewThreadNode[] };
      };
    };
  };
  errors?: Array<{ message: string }>;
}

async function fetchResolvedCommentIds(
  token: string,
  owner: string,
  repo: string,
  pullNumber: number,
  outputChannel?: { appendLine(value: string): void }
): Promise<Set<number>> {
  const query = `
    query GetReviewThreads($owner: String!, $repo: String!, $pullNumber: Int!) {
      repository(owner: $owner, name: $repo) {
        pullRequest(number: $pullNumber) {
          reviewThreads(first: 100) {
            nodes {
              isResolved
              comments(first: 1) {
                nodes { databaseId }
              }
            }
          }
        }
      }
    }
  `;

  let response: Response;
  try {
    response = await fetch('https://api.github.com/graphql', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
      body: JSON.stringify({ query, variables: { owner, repo, pullNumber } }),
    });
  } catch {
    // If we can't fetch resolved threads, fail open (return empty set) so
    // the user still sees comments rather than crashing the entire review.
    outputChannel?.appendLine('[githubApi] fetchResolvedCommentIds: network error, skipping resolved filter');
    return new Set();
  }

  if (!response.ok) {
    outputChannel?.appendLine(`[githubApi] fetchResolvedCommentIds: HTTP ${response.status}, skipping resolved filter`);
    return new Set();
  }

  const data = await response.json() as GraphQLThreadsResponse;
  const threads = data.data?.repository?.pullRequest?.reviewThreads?.nodes ?? [];
  const resolved = new Set<number>();
  for (const t of threads) {
    if (t.isResolved) {
      const id = t.comments.nodes[0]?.databaseId;
      if (id !== undefined) {
        resolved.add(id);
      }
    }
  }
  outputChannel?.appendLine(`[githubApi] fetchResolvedCommentIds: ${resolved.size} resolved thread(s) found`);
  return resolved;
}

export async function resolveReviewThread(
  token: string,
  owner: string,
  repo: string,
  pullNumber: number,
  commentId: number
): Promise<void> {
  const listQuery = `
    query GetReviewThreads($owner: String!, $repo: String!, $pullNumber: Int!) {
      repository(owner: $owner, name: $repo) {
        pullRequest(number: $pullNumber) {
          reviewThreads(first: 100) {
            nodes {
              id
              comments(first: 1) {
                nodes { databaseId }
              }
            }
          }
        }
      }
    }
  `;

  let listResponse: Response;
  try {
    listResponse = await fetch('https://api.github.com/graphql', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
      body: JSON.stringify({ query: listQuery, variables: { owner, repo, pullNumber } }),
    });
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`Network error querying review threads: ${detail}`);
  }

  if (!listResponse.ok) {
    throw new Error(`GraphQL request failed: ${listResponse.status} ${listResponse.statusText}`);
  }

  const listData = await listResponse.json() as GraphQLThreadsResponse;
  if (listData.errors && listData.errors.length > 0) {
    throw new Error(`GraphQL errors: ${listData.errors.map((e) => e.message).join('; ')}`);
  }

  const threads = listData.data?.repository?.pullRequest?.reviewThreads?.nodes ?? [];
  const thread = threads.find(
    (t) => t.comments.nodes[0]?.databaseId === commentId
  );

  if (!thread) {
    throw new Error(`Review thread for comment ${commentId} not found`);
  }

  const mutation = `
    mutation ResolveThread($threadId: ID!) {
      resolveReviewThread(input: { threadId: $threadId }) {
        thread { isResolved }
      }
    }
  `;

  let mutResponse: Response;
  try {
    mutResponse = await fetch('https://api.github.com/graphql', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
      body: JSON.stringify({ query: mutation, variables: { threadId: thread.id } }),
    });
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`Network error resolving review thread: ${detail}`);
  }

  if (!mutResponse.ok) {
    throw new Error(`GraphQL mutation failed: ${mutResponse.status} ${mutResponse.statusText}`);
  }

  const mutData = await mutResponse.json() as { errors?: Array<{ message: string }> };
  if (mutData.errors && mutData.errors.length > 0) {
    throw new Error(`GraphQL mutation errors: ${mutData.errors.map((e) => e.message).join('; ')}`);
  }
}

