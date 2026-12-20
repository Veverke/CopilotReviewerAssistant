/**
 * Phase 9 – Error Handling & Edge Cases
 *
 * Test plan:
 *  buildReplyBody()
 *    - includes the file path in the message
 *    - includes the line range as [startLine-endLine]
 *    - includes a link to the VS Code marketplace
 *    - produces a multi-line string (contains newlines)
 *    - works correctly for a single-line change (startLine === endLine)
 */

import { describe, it, expect, vi } from 'vitest';

vi.mock('vscode', () => ({
  window: { createOutputChannel: vi.fn(() => ({ appendLine: vi.fn(), show: vi.fn(), dispose: vi.fn() })) },
  commands: { registerCommand: vi.fn() },
}));
vi.mock('../../auth', () => ({ getGitHubToken: vi.fn() }));
vi.mock('../../prInput', () => ({ promptForPrUrl: vi.fn(), parsePrUrl: vi.fn(), pickFromOpenPrs: vi.fn() }));
vi.mock('../../githubApi', () => ({
  attachReviewTitles: vi.fn(),
  fetchCopilotComments: vi.fn(),
  fetchCopilotReviewTitles: vi.fn(),
  fetchCurrentUser: vi.fn(),
  fetchHasCopilotReview: vi.fn(),
  fetchPrState: vi.fn(),
  fetchPrDetails: vi.fn(),
  fetchOpenPullRequests: vi.fn(),
  postReplyComment: vi.fn(),
  resolveReviewThread: vi.fn(),
}));
vi.mock('../../workPlanGenerator', () => ({}));
vi.mock('../../reviewPanel', () => ({ ReviewPanel: { createOrShow: vi.fn() } }));
vi.mock('../../fixApplier', () => ({}));
vi.mock('../../gitHelper', () => ({ stageFiles: vi.fn(), commitChanges: vi.fn(), pushChanges: vi.fn(), getRemoteOwnerRepo: vi.fn(), getAllRemoteOwnerRepos: vi.fn() }));

import { buildReplyBody, buildCopilotChatPrompt, buildAnnotatedComments } from '../../extension';

describe('buildReplyBody', () => {
  it('includes the comment file path', () => {
    const body = buildReplyBody('src/foo.ts', 10, 12);
    expect(body).toContain('src/foo.ts');
  });

  it('includes the line range formatted as [startLine-endLine]', () => {
    const body = buildReplyBody('src/foo.ts', 10, 12);
    expect(body).toContain('[10-12]');
  });

  it('works for a single-line change (startLine === endLine)', () => {
    const body = buildReplyBody('src/bar.ts', 5, 5);
    expect(body).toContain('src/bar.ts');
    expect(body).toContain('[5-5]');
  });

  it('contains a link to the VS Code marketplace', () => {
    const body = buildReplyBody('src/foo.ts', 1, 1);
    expect(body).toContain('marketplace.visualstudio.com');
  });

  it('produces a multi-line string', () => {
    const body = buildReplyBody('src/foo.ts', 1, 3);
    expect(body).toContain('\n');
  });
});

// ─── buildCopilotChatPrompt ────────────────────────────────────────────────────

function makeComment(overrides: Partial<import('../../githubApi').ReviewComment> = {}): import('../../githubApi').ReviewComment {
  return {
    id: 1,
    path: 'src/foo.ts',
    line: 10,
    body: 'Use const instead of let',
    diffHunk: '',
    htmlUrl: 'https://github.com/owner/repo/pull/1#comment-1',
    reviewer: 'copilot-pull-request-reviewer[bot]',
    ...overrides,
  };
}

describe('buildCopilotChatPrompt', () => {
  it('includes the file path and line number', () => {
    const prompt = buildCopilotChatPrompt([makeComment()]);
    expect(prompt).toContain('src/foo.ts');
    expect(prompt).toContain('line 10');
  });

  it('includes the reviewer comment body', () => {
    const prompt = buildCopilotChatPrompt([makeComment({ body: 'Rename this variable' })]);
    expect(prompt).toContain('Rename this variable');
  });

  it('does not include user comments section when userReplies is absent', () => {
    const prompt = buildCopilotChatPrompt([makeComment()]);
    expect(prompt).not.toContain("User comments");
  });

  it('includes user comments section when userReplies is present', () => {
    const prompt = buildCopilotChatPrompt([makeComment({ userReplies: ['Do it this way instead'] })]);
    expect(prompt).toContain("User comments");
    expect(prompt).toContain('Do it this way instead');
  });

  it('includes all user replies when multiple are present', () => {
    const prompt = buildCopilotChatPrompt([makeComment({ userReplies: ['First', 'Second'] })]);
    expect(prompt).toContain('First');
    expect(prompt).toContain('Second');
  });

  it('numbers each issue sequentially', () => {
    const comments = [
      makeComment({ id: 1, path: 'a.ts' }),
      makeComment({ id: 2, path: 'b.ts' }),
    ];
    const prompt = buildCopilotChatPrompt(comments);
    expect(prompt).toContain('Issue 1');
    expect(prompt).toContain('Issue 2');
  });
});

// ─── buildAnnotatedComments (Copilot severity wins) ──────────────────────────

describe('buildAnnotatedComments', () => {
  it('uses the severity GitHub Copilot reported and marks its source', () => {
    const [annotated] = buildAnnotatedComments([makeComment({ copilotSeverity: 'high' })]);

    expect(annotated.complexity).toBe('high');
    expect(annotated.complexitySource).toBe('copilot');
    expect(annotated.workPlan).toBe('');
    expect(annotated.comment.copilotSeverity).toBe('high');
  });

  it('falls back to the local heuristic when Copilot did not report a severity', () => {
    const [annotated] = buildAnnotatedComments([
      makeComment({ body: 'Use const instead of let' }),
    ]);

    expect(annotated.complexitySource).toBe('local');
    expect(annotated.complexity).toBe('low');
  });

  it('never lets the local heuristic override a Copilot severity', () => {
    const body = 'Refactor this abstraction layer throughout all callers.';
    const [annotated] = buildAnnotatedComments([makeComment({ body, copilotSeverity: 'low' })]);

    // Locally this body scores HIGH; Copilot's LOW must win.
    expect(annotated.complexity).toBe('low');
    expect(annotated.complexitySource).toBe('copilot');
  });
});

