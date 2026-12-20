import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { doc, onSnapshot } from 'firebase/firestore';
import {
  AlertTriangle,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Eraser,
  Flag,
  LayoutGrid,
  Loader2,
  Send,
  X,
} from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase';
import {
  applyTabSwitchPenalty,
  finalizeExamAttempt,
  saveAttemptProgress,
} from '../services/examService';
import {
  SECTION_SIZE,
  formatDurationHMS,
  optionLabel,
  type ExamAttempt,
  type ExamQuestion,
} from '../types';

const TAB_SWITCH_PENALTY_MINUTES = 10;
const TAB_SWITCH_PENALTY_MS = TAB_SWITCH_PENALTY_MINUTES * 60000;

interface ExamWorkspaceProps {
  attempt: ExamAttempt;
  questions: ExamQuestion[];
  onSubmitted: (info: {
    candidateName: string;
    setName: string;
    examTitle: string;
    submittedAtMs: number;
    autoSubmitted: boolean;
  }) => void;
}

interface LocalDraft {
  responses: Record<string, number>;
  skipped: number[];
  visited: number[];
  currentQuestion: number;
  endsAtMs?: number;
  penaltyCount?: number;
  updatedAtMs: number;
}

function getDraftKey(attemptId: string): string {
  return `shilohu_draft_${attemptId}`;
}

function loadLocalDraft(attemptId: string): LocalDraft | null {
  try {
    const raw = localStorage.getItem(getDraftKey(attemptId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as LocalDraft;
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed;
  } catch {
    return null;
  }
}

function persistLocalDraft(attemptId: string, draft: LocalDraft): void {
  try {
    localStorage.setItem(getDraftKey(attemptId), JSON.stringify(draft));
  } catch {
    // ignore storage quota errors
  }
}

function clearLocalDraft(attemptId: string): void {
  try {
    localStorage.removeItem(getDraftKey(attemptId));
  } catch {
    // ignore
  }
}

export function ExamWorkspace({ attempt, questions, onSubmitted }: ExamWorkspaceProps) {
  // Merge Firestore attempt state with any fresher localStorage draft from before a refresh
  const initial = useMemo(() => {
    const draft = loadLocalDraft(attempt.id);
    const firestoreResponses = attempt.responses || {};
    const mergedResponses =
      draft &&
      draft.responses &&
      Object.keys(draft.responses).length >= Object.keys(firestoreResponses).length
        ? { ...firestoreResponses, ...draft.responses }
        : { ...firestoreResponses };

    const mergedSkipped = new Set<number>([
      ...(attempt.skipped || []),
      ...(draft?.skipped || []),
    ]);
    // Remove any skipped flag for questions that actually have an answer saved
    Object.keys(mergedResponses).forEach((k) => mergedSkipped.delete(Number(k)));

    const mergedVisited = new Set<number>([
      1,
      ...(attempt.visited || []),
      ...(draft?.visited || []),
    ]);

    const curQ = Math.min(
      Math.max(1, draft?.currentQuestion || attempt.currentQuestion || 1),
      Math.max(1, questions.length),
    );
    mergedVisited.add(curQ);

    const mergedEndsAtMs =
      typeof draft?.endsAtMs === 'number' && draft.endsAtMs < attempt.endsAtMs
        ? Math.max(attempt.startedAtMs, draft.endsAtMs)
        : attempt.endsAtMs;
    const mergedPenaltyCount = Math.max(attempt.penaltyCount || 0, draft?.penaltyCount || 0);

    return {
      responses: mergedResponses,
      skipped: Array.from(mergedSkipped),
      visited: Array.from(mergedVisited),
      currentQuestion: curQ,
      endsAtMs: mergedEndsAtMs,
      penaltyCount: mergedPenaltyCount,
    };
  }, [attempt.id]);

  const [responses, setResponses] = useState<Record<string, number>>(initial.responses);
  const [skippedList, setSkippedList] = useState<number[]>(initial.skipped);
  const [visitedList, setVisitedList] = useState<number[]>(initial.visited);
  const [currentQuestion, setCurrentQuestion] = useState<number>(initial.currentQuestion);
  const [highlightedQuestion, setHighlightedQuestion] = useState<number | null>(null);
  const [endsAtMs, setEndsAtMs] = useState<number>(initial.endsAtMs);
  const [extraMinutes, setExtraMinutes] = useState<number>(attempt.extraMinutes || 0);
  const [penaltyCount, setPenaltyCount] = useState<number>(initial.penaltyCount);
  const [penaltyModalOpen, setPenaltyModalOpen] = useState<boolean>(false);
  const [remainingSeconds, setRemainingSeconds] = useState<number>(() =>
    Math.max(0, Math.floor((initial.endsAtMs - Date.now()) / 1000)),
  );
  const [extensionNotice, setExtensionNotice] = useState<{ type: 'add' | 'reduce'; text: string } | null>(null);
  const [mobilePaletteOpen, setMobilePaletteOpen] = useState(false);
  const [confirmSubmitOpen, setConfirmSubmitOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [syncState, setSyncState] = useState<'saved' | 'saving'>('saved');

  const submitTriggeredRef = useRef(false);
  const saveTimerRef = useRef<number | null>(null);
  const highlightTimerRef = useRef<number | null>(null);
  const pendingScrollRef = useRef<number | null>(null);
  const penaltyCooldownRef = useRef<number>(0);
  const blurCheckTimerRef = useRef<number | null>(null);
  const latestStateRef = useRef({
    responses: initial.responses,
    skippedList: initial.skipped,
    visitedList: initial.visited,
    currentQuestion: initial.currentQuestion,
    endsAtMs: initial.endsAtMs,
    extraMinutes: attempt.extraMinutes || 0,
    penaltyCount: initial.penaltyCount,
  });

  useEffect(() => {
    latestStateRef.current = {
      responses,
      skippedList,
      visitedList,
      currentQuestion,
      endsAtMs,
      extraMinutes,
      penaltyCount,
    };
  }, [responses, skippedList, visitedList, currentQuestion, endsAtMs, extraMinutes, penaltyCount]);

  // Save draft to localStorage immediately on every change (guarantees zero data loss on refresh)
  useEffect(() => {
    persistLocalDraft(attempt.id, {
      responses,
      skipped: skippedList,
      visited: visitedList,
      currentQuestion,
      endsAtMs,
      penaltyCount,
      updatedAtMs: Date.now(),
    });
  }, [attempt.id, responses, skippedList, visitedList, currentQuestion, endsAtMs, penaltyCount]);

  // Flush progress to Firestore (debounced >= 1.2s during normal edits, immediate on submit/hide)
  const flushToFirestore = useCallback(async () => {
    if (submitTriggeredRef.current) return;
    const s = latestStateRef.current;
    const elapsedSec = Math.max(0, Math.floor((Date.now() - attempt.startedAtMs) / 1000));
    setSyncState('saving');
    try {
      await saveAttemptProgress({
        attemptId: attempt.id,
        responses: s.responses,
        skipped: s.skippedList,
        visited: s.visitedList,
        currentQuestion: s.currentQuestion,
        timeTakenSeconds: elapsedSec,
      });
    } catch (err) {
      console.error('Background save error:', err);
    } finally {
      setSyncState('saved');
    }
  }, [attempt.id, attempt.startedAtMs]);

  const scheduleSave = useCallback(() => {
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
    }
    saveTimerRef.current = window.setTimeout(() => {
      flushToFirestore();
    }, 1200);
  }, [flushToFirestore]);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
      if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
      if (blurCheckTimerRef.current) window.clearTimeout(blurCheckTimerRef.current);
    };
  }, []);

  // Live Firestore listener ref declared early so local penalty can sync without firing host-reduce notice
  const prevEndsRef = useRef<number>(initial.endsAtMs);

  // Automatic 10-minute penalty when candidate switches to another app or tab
  const triggerTabSwitchPenalty = useCallback(() => {
    if (submitTriggeredRef.current) return;
    const now = Date.now();
    // Debounce so simultaneous blur + visibilitychange only deduct 10 minutes once
    if (now - penaltyCooldownRef.current < 3000) return;
    penaltyCooldownRef.current = now;

    const s = latestStateRef.current;
    const nextEndsAtMs = Math.max(attempt.startedAtMs, s.endsAtMs - TAB_SWITCH_PENALTY_MS);
    const nextPenaltyCount = Math.min(50, s.penaltyCount + 1);
    const elapsedSec = Math.max(0, Math.floor((now - attempt.startedAtMs) / 1000));

    prevEndsRef.current = nextEndsAtMs;
    setEndsAtMs(nextEndsAtMs);
    setPenaltyCount(nextPenaltyCount);
    setRemainingSeconds(Math.max(0, Math.floor((nextEndsAtMs - now) / 1000)));
    setPenaltyModalOpen(true);

    persistLocalDraft(attempt.id, {
      responses: s.responses,
      skipped: s.skippedList,
      visited: s.visitedList,
      currentQuestion: s.currentQuestion,
      endsAtMs: nextEndsAtMs,
      penaltyCount: nextPenaltyCount,
      updatedAtMs: now,
    });

    applyTabSwitchPenalty({
      attemptId: attempt.id,
      newEndsAtMs: nextEndsAtMs,
      penaltyCount: nextPenaltyCount,
      timeTakenSeconds: elapsedSec,
    }).catch((err) => console.error('Tab-switch penalty sync warning:', err));
  }, [attempt.id, attempt.startedAtMs]);

  // Flush on page hide / tab close / app switch and deduct 10 minutes if leaving exam
  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        flushToFirestore();
        triggerTabSwitchPenalty();
      }
    };
    const handleBlur = () => {
      if (blurCheckTimerRef.current) window.clearTimeout(blurCheckTimerRef.current);
      blurCheckTimerRef.current = window.setTimeout(() => {
        if (!document.hasFocus() && !submitTriggeredRef.current) {
          flushToFirestore();
          triggerTabSwitchPenalty();
        }
      }, 200);
    };
    const handleFocus = () => {
      if (blurCheckTimerRef.current) {
        window.clearTimeout(blurCheckTimerRef.current);
        blurCheckTimerRef.current = null;
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('blur', handleBlur);
    window.addEventListener('focus', handleFocus);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('blur', handleBlur);
      window.removeEventListener('focus', handleFocus);
    };
  }, [flushToFirestore, triggerTabSwitchPenalty]);

  // Perform final submission (manual or automatic when time ends)
  const performSubmit = useCallback(
    async (autoSubmitted: boolean) => {
      if (submitTriggeredRef.current) return;
      submitTriggeredRef.current = true;
      setSubmitting(true);
      setConfirmSubmitOpen(false);
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
      }

      const s = latestStateRef.current;
      const submittedAtMs = Date.now();
      const timeTakenSeconds = Math.max(0, Math.floor((submittedAtMs - attempt.startedAtMs) / 1000));

      try {
        await finalizeExamAttempt({
          attemptId: attempt.id,
          responses: s.responses,
          skipped: s.skippedList,
          visited: s.visitedList,
          currentQuestion: s.currentQuestion,
          timeTakenSeconds,
          autoSubmitted,
          submittedAtMs,
        });

        // Trigger server-side PDF report generation & Gmail delivery to host
        fetch('/api/exam/submit', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            attemptId: attempt.id,
            candidateName: attempt.candidateName,
            candidateEmail: attempt.userEmail,
            setId: attempt.setId,
            setName: attempt.setName,
            examTitle: attempt.examTitle,
            totalQuestions: attempt.totalQuestions,
            responses: s.responses,
            skipped: s.skippedList,
            visited: s.visitedList,
            timeTakenSeconds,
            extraMinutes: s.extraMinutes,
            autoSubmitted,
            startedAtMs: attempt.startedAtMs,
            submittedAtMs,
          }),
        }).catch((err) => console.error('Submit email API warning:', err));

        clearLocalDraft(attempt.id);
        onSubmitted({
          candidateName: attempt.candidateName,
          setName: attempt.setName,
          examTitle: attempt.examTitle,
          submittedAtMs,
          autoSubmitted,
        });
      } catch (err) {
        console.error('Submit failed:', err);
        submitTriggeredRef.current = false;
        setSubmitting(false);
      }
    },
    [attempt, onSubmitted],
  );

  // Live Firestore listener for Host Time Extensions/Reductions & external status changes
  useEffect(() => {
    const ref = doc(db, 'examAttempts', attempt.id);
    const unsubscribe = onSnapshot(
      ref,
      (snap) => {
        if (!snap.exists()) return;
        const data = snap.data() as ExamAttempt;

        if (typeof data.penaltyCount === 'number') {
          setPenaltyCount((prev) => Math.max(prev, data.penaltyCount || 0));
        }

        if (typeof data.endsAtMs === 'number' && data.endsAtMs !== prevEndsRef.current) {
          const deltaMins = Math.round((data.endsAtMs - prevEndsRef.current) / 60000);
          prevEndsRef.current = data.endsAtMs;
          setEndsAtMs(data.endsAtMs);
          setExtraMinutes(data.extraMinutes || 0);
          setRemainingSeconds(Math.max(0, Math.floor((data.endsAtMs - Date.now()) / 1000)));
          if (deltaMins > 0) {
            setExtensionNotice({
              type: 'add',
              text: `Host extended your exam time by +${deltaMins} minute${deltaMins > 1 ? 's' : ''}.`,
            });
            window.setTimeout(() => setExtensionNotice(null), 8000);
          } else if (deltaMins < 0) {
            setExtensionNotice({
              type: 'reduce',
              text: `Host reduced your exam time by ${Math.abs(deltaMins)} minute${Math.abs(deltaMins) > 1 ? 's' : ''}.`,
            });
            window.setTimeout(() => setExtensionNotice(null), 8000);
          }
        }

        // If host force-submitted this attempt
        if (
          (data.status === 'submitted' || data.status === 'time_up') &&
          !submitTriggeredRef.current
        ) {
          submitTriggeredRef.current = true;
          clearLocalDraft(attempt.id);
          onSubmitted({
            candidateName: attempt.candidateName,
            setName: attempt.setName,
            examTitle: attempt.examTitle,
            submittedAtMs: data.submittedAtMs || Date.now(),
            autoSubmitted: data.autoSubmitted ?? true,
          });
        }
      },
      (err) => {
        handleFirestoreError(err, OperationType.GET, `examAttempts/${attempt.id}`);
      },
    );

    return unsubscribe;
  }, [attempt.id, attempt.candidateName, attempt.setName, attempt.examTitle, onSubmitted]);

  // Countdown timer driven strictly by endsAtMs (immune to refresh reset!)
  useEffect(() => {
    const tick = () => {
      const rem = Math.max(0, Math.floor((endsAtMs - Date.now()) / 1000));
      setRemainingSeconds(rem);
      if (rem === 0 && !submitTriggeredRef.current) {
        performSubmit(true);
      }
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [endsAtMs, performSubmit]);

  const totalQuestions = questions.length;
  const totalPages = Math.max(1, Math.ceil(totalQuestions / SECTION_SIZE));
  const currentPageIndex = Math.floor((currentQuestion - 1) / SECTION_SIZE);
  const pageStartNum = currentPageIndex * SECTION_SIZE + 1;
  const pageEndNum = Math.min(totalQuestions, (currentPageIndex + 1) * SECTION_SIZE);

  // All 50 bits belonging to the active page
  const pageQuestions = useMemo(() => {
    return questions.slice(currentPageIndex * SECTION_SIZE, (currentPageIndex + 1) * SECTION_SIZE);
  }, [questions, currentPageIndex]);

  // All pages grouped for the right-side 1..200 palette
  const palettePages = useMemo(() => {
    return Array.from({ length: totalPages }, (_, pageIdx) => {
      const start = pageIdx * SECTION_SIZE + 1;
      const end = Math.min(totalQuestions, (pageIdx + 1) * SECTION_SIZE);
      const numbers = Array.from({ length: Math.max(0, end - start + 1) }, (_, i) => start + i);
      return { pageIdx, start, end, numbers };
    });
  }, [totalPages, totalQuestions]);

  // Smoothly scroll to a clicked bit card once the target page has rendered
  useEffect(() => {
    const target = pendingScrollRef.current;
    if (target === null) return;
    const targetPage = Math.floor((target - 1) / SECTION_SIZE);
    if (targetPage !== currentPageIndex) return;

    pendingScrollRef.current = null;
    window.requestAnimationFrame(() => {
      const el = document.getElementById(`bit-card-${target}`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      setHighlightedQuestion(target);
      if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = window.setTimeout(() => {
        setHighlightedQuestion((prev) => (prev === target ? null : prev));
      }, 2200);
    });
  }, [currentPageIndex, currentQuestion]);

  const skippedSet = useMemo(() => new Set(skippedList), [skippedList]);
  const visitedSet = useMemo(() => new Set(visitedList), [visitedList]);

  const counts = useMemo(() => {
    const attempted = Object.keys(responses).length;
    const skipped = skippedSet.size;
    let visitedNotAnswered = 0;
    visitedSet.forEach((n) => {
      if (!Object.prototype.hasOwnProperty.call(responses, String(n)) && !skippedSet.has(n)) {
        visitedNotAnswered++;
      }
    });
    const notVisited = Math.max(0, totalQuestions - visitedSet.size);
    return { attempted, skipped, visitedNotAnswered, notVisited };
  }, [responses, skippedSet, visitedSet, totalQuestions]);

  const goToQuestion = useCallback(
    (qNum: number) => {
      const clamped = Math.min(Math.max(1, qNum), totalQuestions);
      const targetPage = Math.floor((clamped - 1) / SECTION_SIZE);
      pendingScrollRef.current = clamped;
      setCurrentQuestion(clamped);
      setVisitedList((prev) => (prev.includes(clamped) ? prev : [...prev, clamped]));
      setMobilePaletteOpen(false);
      // If staying on the same page, scroll right away
      if (targetPage === currentPageIndex) {
        pendingScrollRef.current = null;
        window.requestAnimationFrame(() => {
          const el = document.getElementById(`bit-card-${clamped}`);
          if (el) {
            el.scrollIntoView({ behavior: 'smooth', block: 'center' });
          }
          setHighlightedQuestion(clamped);
          if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
          highlightTimerRef.current = window.setTimeout(() => {
            setHighlightedQuestion((prev) => (prev === clamped ? null : prev));
          }, 2200);
        });
      }
      scheduleSave();
    },
    [totalQuestions, currentPageIndex, scheduleSave],
  );

  const goToPage = useCallback(
    (pageIdx: number) => {
      const clampedPage = Math.min(Math.max(0, pageIdx), totalPages - 1);
      const firstBit = clampedPage * SECTION_SIZE + 1;
      setCurrentQuestion(firstBit);
      setVisitedList((prev) => (prev.includes(firstBit) ? prev : [...prev, firstBit]));
      window.scrollTo({ top: 0, behavior: 'smooth' });
      scheduleSave();
    },
    [totalPages, scheduleSave],
  );

  const handleSelectOption = (qNum: number, optionIndex: number) => {
    const key = String(qNum);
    setCurrentQuestion(qNum);
    setResponses((prev) => ({ ...prev, [key]: optionIndex }));
    setSkippedList((prev) => prev.filter((n) => n !== qNum));
    setVisitedList((prev) => (prev.includes(qNum) ? prev : [...prev, qNum]));
    scheduleSave();
  };

  const handleClearResponse = (qNum: number) => {
    const key = String(qNum);
    setCurrentQuestion(qNum);
    setResponses((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    scheduleSave();
  };

  const handleToggleSkip = (qNum: number) => {
    const key = String(qNum);
    setCurrentQuestion(qNum);
    setVisitedList((prev) => (prev.includes(qNum) ? prev : [...prev, qNum]));
    if (!Object.prototype.hasOwnProperty.call(responses, key)) {
      setSkippedList((prev) =>
        prev.includes(qNum) ? prev.filter((n) => n !== qNum) : [...prev, qNum],
      );
    }
    scheduleSave();
  };

  // Color-coded screen warning zones requested by host:
  // Last 30 min -> Yellow | Last 20 min -> Orange | Last 10 min -> Red
  const timeZone: 'normal' | 'yellow' | 'orange' | 'red' =
    remainingSeconds <= 600
      ? 'red'
      : remainingSeconds <= 1200
        ? 'orange'
        : remainingSeconds <= 1800
          ? 'yellow'
          : 'normal';

  const screenBgClass =
    timeZone === 'red'
      ? 'bg-red-200'
      : timeZone === 'orange'
        ? 'bg-orange-200'
        : timeZone === 'yellow'
          ? 'bg-yellow-200'
          : 'shilohu-backdrop-light';

  const headerBgClass =
    timeZone === 'red'
      ? 'bg-red-100/95 border-red-400'
      : timeZone === 'orange'
        ? 'bg-orange-100/95 border-orange-400'
        : timeZone === 'yellow'
          ? 'bg-yellow-100/95 border-yellow-400'
          : 'bg-white/95 border-slate-200';

  const timerClass =
    timeZone === 'red'
      ? 'bg-red-600 border-red-700 text-white'
      : timeZone === 'orange'
        ? 'bg-orange-500 border-orange-600 text-white'
        : timeZone === 'yellow'
          ? 'bg-yellow-400 border-yellow-600 text-yellow-950'
          : 'bg-blue-50 border-blue-200 text-blue-900';

  const isLastPage = currentPageIndex === totalPages - 1;

  const getBitStatus = (num: number): 'attempted' | 'skipped' | 'visited' | 'not_visited' => {
    if (Object.prototype.hasOwnProperty.call(responses, String(num))) return 'attempted';
    if (skippedSet.has(num)) return 'skipped';
    if (visitedSet.has(num)) return 'visited';
    return 'not_visited';
  };

  const renderPaletteContent = () => (
    <div className="flex flex-col h-full min-h-0">
      <div className="flex items-center justify-between mb-3 shrink-0">
        <div>
          <h2 className="text-sm font-bold text-slate-900">All {totalQuestions} Bits</h2>
          <p className="text-[11px] text-slate-500">Click any number to open that bit</p>
        </div>
        <button
          type="button"
          onClick={() => setMobilePaletteOpen(false)}
          className="lg:hidden p-1 text-slate-500 hover:text-slate-900"
          aria-label="Close question palette"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      {/* Dual-coded status legend with tabular counts */}
      <div className="grid grid-cols-2 gap-2 pb-3 mb-3 border-b border-slate-200 text-xs shrink-0">
        <div className="flex items-center gap-2">
          <span className="inline-flex h-4 w-4 items-center justify-center rounded bg-emerald-600 text-white shrink-0">
            <Check className="h-2.5 w-2.5" aria-hidden="true" />
          </span>
          <span className="text-slate-600">
            Attempted <strong className="text-slate-900 tabular-nums">{counts.attempted}</strong>
          </span>
        </div>
        <div className="flex items-center gap-2">
          <span className="inline-flex h-4 w-4 items-center justify-center rounded bg-amber-500 text-white shrink-0">
            <Flag className="h-2.5 w-2.5" aria-hidden="true" />
          </span>
          <span className="text-slate-600">
            Skipped <strong className="text-slate-900 tabular-nums">{counts.skipped}</strong>
          </span>
        </div>
        <div className="flex items-center gap-2">
          <span className="inline-flex h-4 w-4 items-center justify-center rounded border-2 border-blue-600 bg-blue-50 text-blue-700 font-bold text-[10px] shrink-0">
            !
          </span>
          <span className="text-slate-600">
            Visited <strong className="text-slate-900 tabular-nums">{counts.visitedNotAnswered}</strong>
          </span>
        </div>
        <div className="flex items-center gap-2">
          <span className="inline-flex h-4 w-4 items-center justify-center rounded border border-slate-300 bg-slate-100 text-slate-500 text-[10px] shrink-0">
            –
          </span>
          <span className="text-slate-600">
            Not Visited <strong className="text-slate-900 tabular-nums">{counts.notVisited}</strong>
          </span>
        </div>
      </div>

      {/* ALL 200 Numbers Grouped by Page (1–50, 51–100, 101–150, 151–200) */}
      <div className="flex-1 min-h-0 overflow-y-auto pr-1 space-y-3">
        {palettePages.map(({ pageIdx, start, end, numbers }) => {
          const isCurrentPage = pageIdx === currentPageIndex;
          return (
            <div key={pageIdx}>
              <button
                type="button"
                onClick={() => goToPage(pageIdx)}
                className={`w-full flex items-center justify-between text-[11px] font-bold px-2 py-1 rounded mb-1.5 transition-colors ${
                  isCurrentPage
                    ? 'bg-blue-50 text-blue-900 border border-blue-200'
                    : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                <span>
                  Page {pageIdx + 1} ({start}–{end})
                </span>
                <span className="tabular-nums text-[10px] opacity-80">
                  {numbers.filter((n) => Object.prototype.hasOwnProperty.call(responses, String(n))).length}
                  /{numbers.length}
                </span>
              </button>
              <div className="grid grid-cols-5 gap-1">
                {numbers.map((num) => {
                  const st = getBitStatus(num);
                  const isCurrent = num === currentQuestion;
                  let cls =
                    'bg-slate-100 text-slate-700 border border-slate-200 hover:bg-slate-200';
                  if (st === 'attempted') {
                    cls = 'bg-emerald-600 text-white border border-emerald-700 hover:bg-emerald-700';
                  } else if (st === 'skipped') {
                    cls = 'bg-amber-500 text-white border border-amber-600 hover:bg-amber-600';
                  } else if (st === 'visited') {
                    cls = 'bg-blue-50 text-blue-800 border-2 border-blue-600 hover:bg-blue-100';
                  }

                  return (
                    <button
                      key={num}
                      type="button"
                      onClick={() => goToQuestion(num)}
                      aria-label={`Open bit ${num} (${st.replace('_', ' ')})`}
                      className={`h-7 rounded text-[11px] font-semibold tabular-nums transition-transform ${cls} ${
                        isCurrent ? 'ring-2 ring-offset-1 ring-slate-900' : ''
                      }`}
                    >
                      {num}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      {/* Summary Footer inside Palette */}
      <div className="pt-3 mt-3 border-t border-slate-200 space-y-2 shrink-0">
        <p className="text-xs text-slate-500 text-center tabular-nums">
          {counts.attempted} / {totalQuestions} attempted ·{' '}
          {syncState === 'saving' ? 'Saving...' : 'Saved'}
        </p>
        {isLastPage && (
          <button
            type="button"
            onClick={() => setConfirmSubmitOpen(true)}
            disabled={submitting}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-semibold rounded-lg transition-colors"
          >
            <Send className="h-4 w-4" aria-hidden="true" />
            Submit Exam
          </button>
        )}
      </div>
    </div>
  );

  return (
    <div className={`min-h-screen transition-colors duration-500 flex flex-col ${screenBgClass}`}>
      {/* Compact Sticky Header */}
      <header className={`sticky top-0 z-30 backdrop-blur-md border-b shadow-xs transition-colors duration-500 ${headerBgClass}`}>
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-14 sm:h-16 flex items-center justify-between gap-4">
          <div className="min-w-0">
            <h1 className="text-sm sm:text-base font-bold text-slate-900 truncate">
              {attempt.setName}
            </h1>
            <p className="text-xs text-slate-600 truncate">
              {attempt.candidateName} · Page {currentPageIndex + 1} of {totalPages} (Bits {pageStartNum}–{pageEndNum})
              {penaltyCount > 0 ? ` · −${penaltyCount * TAB_SWITCH_PENALTY_MINUTES}m penalty` : ''}
            </p>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {/* Live Countdown Timer */}
            <div
              aria-live="polite"
              className={`flex items-center gap-2 px-3 py-1.5 rounded-lg border font-mono text-sm sm:text-base font-bold tabular-nums transition-colors duration-500 ${timerClass}`}
            >
              <Clock className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{formatDurationHMS(remainingSeconds)}</span>
              {timeZone === 'red' && (
                <span className="hidden sm:inline text-xs font-sans">Last 10m!</span>
              )}
              {timeZone === 'orange' && (
                <span className="hidden sm:inline text-xs font-sans">Last 20m</span>
              )}
              {timeZone === 'yellow' && (
                <span className="hidden sm:inline text-xs font-sans">Last 30m</span>
              )}
            </div>

            <button
              type="button"
              onClick={() => setMobilePaletteOpen(true)}
              className="lg:hidden inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 border border-slate-300 rounded-lg bg-white hover:bg-slate-50 whitespace-nowrap"
            >
              <LayoutGrid className="h-4 w-4" aria-hidden="true" />
              All {totalQuestions}
            </button>
          </div>
        </div>
      </header>

      {/* Time-Zone Warning Banner (Yellow 30m / Orange 20m / Red 10m) */}
      {timeZone !== 'normal' && (
        <div
          role="status"
          className={`px-4 py-2 text-xs sm:text-sm font-bold text-center border-b ${
            timeZone === 'red'
              ? 'bg-red-700 text-white border-red-800'
              : timeZone === 'orange'
                ? 'bg-orange-600 text-white border-orange-700'
                : 'bg-yellow-400 text-yellow-950 border-yellow-500'
          }`}
        >
          {timeZone === 'red'
            ? 'Final Warning: Less than 10 minutes remaining! Exam will auto-submit when time ends.'
            : timeZone === 'orange'
              ? 'Hurry Up: Less than 20 minutes remaining. Please finish and review skipped bits.'
              : 'Reminder: Less than 30 minutes remaining.'}
        </div>
      )}

      {/* Live Host Time Extension / Reduction Notice */}
      {extensionNotice && (
        <div
          role="status"
          className={`px-4 py-2.5 text-sm font-medium text-center text-white ${
            extensionNotice.type === 'add' ? 'bg-emerald-700' : 'bg-red-700'
          }`}
        >
          {extensionNotice.text}
        </div>
      )}

      {/* 4-Page Switcher Bar (50 bits per page) */}
      <div className="bg-white/95 border-b border-slate-200">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-2.5 flex items-center gap-2 overflow-x-auto">
          {palettePages.map(({ pageIdx, start, end, numbers }) => {
            const active = pageIdx === currentPageIndex;
            const pageAttempted = numbers.filter((n) =>
              Object.prototype.hasOwnProperty.call(responses, String(n)),
            ).length;
            return (
              <button
                key={pageIdx}
                type="button"
                onClick={() => goToPage(pageIdx)}
                className={`px-3.5 py-2 rounded-lg text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap shrink-0 tabular-nums ${
                  active
                    ? 'bg-blue-700 text-white shadow-xs'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                Page {pageIdx + 1} ({start}–{end}) · {pageAttempted}/{numbers.length}
              </button>
            );
          })}
        </div>
      </div>

      {/* Main Split Workspace: 50 Bits on Left + All 200 Numbers on Right */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-3 sm:px-6 pt-5 pb-24 lg:py-6 grid grid-cols-1 lg:grid-cols-12 gap-5 lg:gap-6 items-start">
        {/* Left: Current Page with 50 Telugu Objective Bits */}
        <section className="lg:col-span-8 xl:col-span-9 space-y-4">
          <div className="bg-white rounded-xl border border-slate-200 px-5 py-3.5 flex flex-wrap items-center justify-between gap-2 text-xs sm:text-sm">
            <span className="font-bold text-blue-900">
              Page {currentPageIndex + 1} of {totalPages} — Bits {pageStartNum} to {pageEndNum}
            </span>
            <span className="text-slate-500 tabular-nums">
              {pageQuestions.filter((q) => Object.prototype.hasOwnProperty.call(responses, String(q.number))).length}{' '}
              of {pageQuestions.length} answered on this page · 1 Mark each
            </span>
          </div>

          {pageQuestions.map((q) => {
            const selectedOpt = Object.prototype.hasOwnProperty.call(responses, String(q.number))
              ? responses[String(q.number)]
              : null;
            const isSkipped = skippedSet.has(q.number);
            const isHighlighted = highlightedQuestion === q.number;
            const isAnswered = selectedOpt !== null;

            return (
              <article
                key={q.number}
                id={`bit-card-${q.number}`}
                onClick={() => {
                  if (!visitedSet.has(q.number)) {
                    setVisitedList((prev) => (prev.includes(q.number) ? prev : [...prev, q.number]));
                  }
                  setCurrentQuestion(q.number);
                }}
                className={`bg-white rounded-xl border shadow-xs p-5 sm:p-6 transition-all scroll-mt-24 ${
                  isHighlighted
                    ? 'border-blue-600 ring-2 ring-blue-300 shadow-md'
                    : isAnswered
                      ? 'border-emerald-200'
                      : isSkipped
                        ? 'border-amber-300'
                        : 'border-slate-200'
                }`}
              >
                {/* Bit Header */}
                <div className="flex flex-wrap items-center justify-between gap-2 pb-3 mb-3.5 border-b border-slate-100">
                  <div className="flex items-center gap-2 text-xs sm:text-sm tabular-nums">
                    <span
                      className={`inline-flex items-center justify-center min-w-[2.25rem] h-7 px-2 rounded-md font-bold text-xs ${
                        isAnswered
                          ? 'bg-emerald-600 text-white'
                          : isSkipped
                            ? 'bg-amber-500 text-white'
                            : 'bg-blue-50 text-blue-800 border border-blue-200'
                      }`}
                    >
                      {q.number}
                    </span>
                    <span className="text-slate-500">1 Mark</span>
                    {isAnswered && (
                      <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        Answered
                      </span>
                    )}
                    {isSkipped && !isAnswered && (
                      <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700">
                        <Flag className="h-3.5 w-3.5" aria-hidden="true" />
                        Skipped
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5">
                    {isAnswered && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleClearResponse(q.number);
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-600 hover:text-slate-900 border border-slate-200 rounded-md hover:bg-slate-50"
                      >
                        <Eraser className="h-3.5 w-3.5" aria-hidden="true" />
                        Clear
                      </button>
                    )}
                    {!isAnswered && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleToggleSkip(q.number);
                        }}
                        className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold rounded-md border transition-colors ${
                          isSkipped
                            ? 'bg-amber-100 text-amber-900 border-amber-300'
                            : 'bg-amber-50 text-amber-800 border-amber-200 hover:bg-amber-100'
                        }`}
                      >
                        <Flag className="h-3.5 w-3.5" aria-hidden="true" />
                        {isSkipped ? 'Skipped' : 'Skip'}
                      </button>
                    )}
                  </div>
                </div>

                {/* Telugu Question Text */}
                <p className="font-telugu text-base sm:text-xl font-semibold text-slate-900 leading-relaxed whitespace-pre-wrap mb-4">
                  {q.text}
                </p>

                {/* Options Grid */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {q.options.map((optText, idx) => {
                    const selected = selectedOpt === idx;
                    return (
                      <button
                        key={idx}
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleSelectOption(q.number, idx);
                        }}
                        className={`w-full text-left px-3.5 py-3 rounded-lg border-2 transition-colors flex items-start gap-2.5 ${
                          selected
                            ? 'border-blue-700 bg-blue-50/85 text-slate-900'
                            : 'border-slate-200 bg-white hover:border-blue-300 hover:bg-slate-50 text-slate-800'
                        }`}
                      >
                        <span
                          className={`mt-0.5 inline-flex h-6 w-6 items-center justify-center rounded-full text-xs font-bold shrink-0 ${
                            selected
                              ? 'bg-blue-700 text-white'
                              : 'bg-slate-100 text-slate-700 border border-slate-300'
                          }`}
                        >
                          {optionLabel(idx)}
                        </span>
                        <span className="font-telugu text-sm sm:text-base leading-relaxed flex-1">
                          {optText}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </article>
            );
          })}

          {/* Page Navigation / Final Submit Bar */}
          <div className="bg-white rounded-xl border border-slate-200 p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => goToPage(currentPageIndex - 1)}
              disabled={currentPageIndex <= 0}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 text-sm font-semibold text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap"
            >
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
              Previous Page
            </button>

            <span className="text-xs sm:text-sm font-semibold text-slate-600 tabular-nums">
              Page {currentPageIndex + 1} of {totalPages}
            </span>

            {!isLastPage ? (
              <button
                type="button"
                onClick={() => goToPage(currentPageIndex + 1)}
                className="inline-flex items-center gap-1.5 px-5 py-2.5 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg whitespace-nowrap"
              >
                Next Page (50 Bits)
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmSubmitOpen(true)}
                disabled={submitting}
                className="inline-flex items-center gap-2 px-6 py-2.5 text-sm font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg whitespace-nowrap"
              >
                <Send className="h-4 w-4" aria-hidden="true" />
                Submit Exam
              </button>
            )}
          </div>
        </section>

        {/* Right: Desktop Sticky Palette Showing ALL 200 Numbers */}
        <aside className="hidden lg:flex lg:flex-col lg:col-span-4 xl:col-span-3 bg-white rounded-xl border border-slate-200 shadow-sm p-4 sticky top-20 h-[calc(100vh-6rem)]">
          {renderPaletteContent()}
        </aside>
      </main>

      {/* Mobile Bottom Quick-Jump Bar */}
      <div className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-white/95 backdrop-blur-md border-t border-slate-200 shadow-[0_-4px_16px_rgba(15,23,42,0.08)] px-4 py-2.5 flex items-center justify-between gap-3">
        <div className="min-w-0 text-xs">
          <p className="font-bold text-slate-900 tabular-nums">
            {counts.attempted} / {totalQuestions} Attempted
          </p>
          <p className="text-slate-500 tabular-nums">
            Page {currentPageIndex + 1}/{totalPages} · {counts.skipped} Skipped
          </p>
        </div>
        <button
          type="button"
          onClick={() => setMobilePaletteOpen(true)}
          className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-gradient-to-r from-blue-700 to-indigo-700 text-white text-xs font-semibold shadow-sm whitespace-nowrap shrink-0"
        >
          <LayoutGrid className="h-4 w-4" aria-hidden="true" />
          All {totalQuestions} Numbers
        </button>
      </div>

      {/* Mobile Palette Drawer */}
      {mobilePaletteOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="flex-1 bg-slate-900/50 backdrop-blur-xs"
            onClick={() => setMobilePaletteOpen(false)}
          />
          <div className="w-80 max-w-[85vw] bg-white h-full p-4 shadow-2xl flex flex-col">
            {renderPaletteContent()}
          </div>
        </div>
      )}

      {/* Automatic 10-Minute App/Tab Switch Penalty Modal */}
      {penaltyModalOpen && (
        <div
          role="alertdialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-red-950/70 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="w-full max-w-md bg-white rounded-2xl border-2 border-red-500 shadow-2xl p-6 sm:p-7 space-y-4">
            <div className="flex items-start gap-3">
              <div className="h-10 w-10 rounded-full bg-red-100 text-red-700 flex items-center justify-center shrink-0">
                <AlertTriangle className="h-5 w-5" aria-hidden="true" />
              </div>
              <div>
                <h2 className="text-lg font-bold text-red-800">
                  −10 Minutes Penalty Applied
                </h2>
                <p className="text-sm text-slate-700 mt-1 leading-relaxed">
                  You moved away from the exam screen to another app or tab.{' '}
                  <strong>{TAB_SWITCH_PENALTY_MINUTES} minutes have been automatically reduced</strong>{' '}
                  from your remaining time. Please stay on this page until you submit.
                </p>
                <p className="text-xs text-slate-500 mt-2 tabular-nums">
                  Total penalties: <strong>{penaltyCount}×</strong> (−
                  {penaltyCount * TAB_SWITCH_PENALTY_MINUTES} minutes) · Remaining:{' '}
                  <strong className="font-mono">{formatDurationHMS(remainingSeconds)}</strong>
                </p>
              </div>
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setPenaltyModalOpen(false)}
                className="px-5 py-2.5 text-sm font-semibold text-white bg-red-700 hover:bg-red-800 rounded-lg"
              >
                I Understand — Return to Exam
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Submit Confirmation Modal (Counts only — ZERO score or answers!) */}
      {confirmSubmitOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white rounded-2xl border border-slate-200 shadow-2xl p-6 sm:p-7">
            <div className="flex items-start gap-3 mb-4">
              <div className="h-10 w-10 rounded-full bg-amber-50 text-amber-700 flex items-center justify-center shrink-0">
                <AlertTriangle className="h-5 w-5" aria-hidden="true" />
              </div>
              <div>
                <h2 className="text-lg font-bold text-slate-900">Submit Final Exam?</h2>
                <p className="text-sm text-slate-600 mt-1">
                  Once submitted, you cannot return or change your answers.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3 py-4 my-4 border-t border-b border-slate-200 text-center">
              <div>
                <p className="text-xs text-slate-500">Attempted</p>
                <p className="text-lg font-bold text-emerald-700 tabular-nums">{counts.attempted}</p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Skipped</p>
                <p className="text-lg font-bold text-amber-700 tabular-nums">{counts.skipped}</p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Not Visited</p>
                <p className="text-lg font-bold text-slate-700 tabular-nums">{counts.notVisited}</p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setConfirmSubmitOpen(false)}
                disabled={submitting}
                className="px-4 py-2.5 text-sm font-semibold text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50"
              >
                Continue Exam
              </button>
              <button
                type="button"
                onClick={() => performSubmit(false)}
                disabled={submitting}
                className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg disabled:bg-blue-400"
              >
                {submitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                {submitting ? 'Submitting...' : 'Confirm Submit'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
