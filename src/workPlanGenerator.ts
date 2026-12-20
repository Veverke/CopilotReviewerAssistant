import { ReviewComment } from './githubApi';

export type ComplexityScore = 'low' | 'medium' | 'high';

/** Where the displayed complexity comes from. */
export type ComplexitySource = 'copilot' | 'local';

export interface AnnotatedComment {
  comment: ReviewComment;
  workPlan: string;
  complexity?: ComplexityScore;
  /** Set when Copilot itself reported a severity for the comment. */
  complexitySource?: ComplexitySource;
  fileFound?: boolean;
  warnings?: string[];
}
