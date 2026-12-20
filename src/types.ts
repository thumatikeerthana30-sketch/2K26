export const EXAM_BRAND_TITLE = '2K26 SHILOHU PRAYER HALL GRAND TEST';
export const DEFAULT_DURATION_MINUTES = 80; // 1 hour 20 minutes
export const SECTION_SIZE = 50; // 50 bits per section (up to 200 bits => 4 sections)
export const HOST_RESULT_EMAIL = 'pauljalli25@gmail.com';
export const ADMIN_EMAILS = ['pauljalli25@gmail.com', 'thumatikeerthana30@gmail.com'];

export interface ExamQuestion {
  number: number; // 1-based bit number
  text: string;
  options: string[]; // Typically 4 options: A, B, C, D
}

export interface ParsedExamQuestion extends ExamQuestion {
  correctIndex: number; // 0-based index, -1 if not yet marked
}

export interface ExamSet {
  id: string;
  title: string;
  setName: string;
  description?: string;
  durationMinutes: number;
  totalQuestions: number;
  chunkCount: number;
  marksPerQuestion: number;
  isActive: boolean;
  createdByUid: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface ExamAnswerKey {
  setId: string;
  setName: string;
  totalQuestions: number;
  answers: Record<string, number>; // questionNumber string -> 0-based option index
  updatedAt?: unknown;
}

export type AttemptStatus = 'in_progress' | 'submitted' | 'time_up';

export interface ExamAttempt {
  id: string;
  userId: string;
  userEmail: string;
  candidateName: string;
  setId: string;
  setName: string;
  examTitle: string;
  totalQuestions: number;
  durationMinutes: number;
  extraMinutes: number;
  penaltyCount?: number;
  startedAtMs: number;
  endsAtMs: number;
  status: AttemptStatus;
  responses: Record<string, number>; // "1": 0 (0-based option index)
  skipped: number[]; // question numbers explicitly skipped
  visited: number[]; // question numbers opened/visited
  currentQuestion: number; // 1-based
  attemptedCount: number;
  skippedCount: number;
  visitedCount: number;
  timeTakenSeconds: number;
  autoSubmitted: boolean;
  submittedAtMs: number;
  emailSent: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type ResultEmailStatus = 'pending' | 'sent' | 'failed' | 'not_configured';

export interface ExamResult {
  attemptId: string;
  userId: string;
  candidateName: string;
  candidateEmail: string;
  setId: string;
  setName: string;
  examTitle: string;
  totalQuestions: number;
  attemptedCount: number;
  skippedCount: number;
  notVisitedCount: number;
  rightCount: number;
  wrongCount: number;
  score: number;
  maxScore: number;
  percentage: number;
  timeTakenSeconds: number;
  extraMinutes: number;
  autoSubmitted: boolean;
  startedAtMs: number;
  submittedAtMs: number;
  emailStatus: ResultEmailStatus;
  gradedAt?: unknown;
  updatedAt?: unknown;
}

export interface ResultReportPayload {
  attemptId: string;
  candidateName: string;
  candidateEmail: string;
  setId: string;
  setName: string;
  examTitle: string;
  totalQuestions: number;
  attemptedCount: number;
  skippedCount: number;
  notVisitedCount: number;
  rightCount: number | null;
  wrongCount: number | null;
  score: number | null;
  maxScore: number;
  percentage: number | null;
  timeTakenSeconds: number;
  extraMinutes: number;
  autoSubmitted: boolean;
  startedAtMs: number;
  submittedAtMs: number;
  graded: boolean;
  breakdown?: Array<{
    number: number;
    selectedIndex: number | null;
    correctIndex: number | null;
    status: 'right' | 'wrong' | 'skipped' | 'unanswered';
  }>;
}

export function formatDurationHMS(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  return [hrs, mins, secs].map((n) => String(n).padStart(2, '0')).join(':');
}

export function formatDurationReadable(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const parts: string[] = [];
  if (hrs > 0) parts.push(`${hrs}h`);
  if (mins > 0 || hrs > 0) parts.push(`${mins}m`);
  parts.push(`${secs}s`);
  return parts.join(' ');
}

export function formatIST(ms: number): string {
  if (!ms || ms <= 0) return '—';
  try {
    return new Date(ms).toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: true,
    }) + ' IST';
  } catch {
    return new Date(ms).toISOString();
  }
}

export function optionLabel(index: number): string {
  return ['A', 'B', 'C', 'D', 'E', 'F'][index] || String(index + 1);
}

export function sanitizeId(input: string): string {
  return input
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 100);
}
