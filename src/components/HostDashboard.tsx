import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import { collection, limit, onSnapshot, query } from 'firebase/firestore';
import {
  ArrowLeft,
  Award,
  CheckCircle2,
  Clock,
  Download,
  FileSpreadsheet,
  KeyRound,
  Loader2,
  Lock,
  LogOut,
  Mail,
  Minus,
  Plus,
  Printer,
  RefreshCw,
  Search,
  Shield,
  Target,
  Trash2,
  Trophy,
  Users,
} from 'lucide-react';
import { PREDEFINED_EXAM_SETS } from '../data/predefinedSets';
import { db, handleFirestoreError, OperationType, signInWithGoogle, signOutUser } from '../firebase';
import {
  adjustSetTime,
  clearAllExamHistory,
  deleteAttemptAndResult,
  extendAttemptTime,
  fetchAllAnswerKeys,
  fetchAllExamResults,
  fetchAllExamSets,
  markResultEmailStatus,
  publishPreparedExamSet,
  saveGradedResult,
} from '../services/examService';
import {
  ADMIN_EMAILS,
  EXAM_BRAND_TITLE,
  HOST_RESULT_EMAIL,
  formatDurationHMS,
  formatDurationReadable,
  formatIST,
  type ExamAnswerKey,
  type ExamAttempt,
  type ExamResult,
  type ExamSet,
  type ResultReportPayload,
} from '../types';
import { HostPaperManager } from './HostPaperManager';

interface HostDashboardProps {
  user: User | null;
  authReady: boolean;
  onBackToExam: () => void;
}

type HostTab = 'live' | 'scoreboard' | 'results' | 'papers';

export function HostDashboard({ user, authReady, onBackToExam }: HostDashboardProps) {
  // Server-verified Host password token held ONLY in React memory (never localStorage)
  const [hostToken, setHostToken] = useState<string>('');
  const [statusLoading, setStatusLoading] = useState(true);
  const [needsFirstRunSetup, setNeedsFirstRunSetup] = useState(false);
  const [smtpConfigured, setSmtpConfigured] = useState(false);
  const [resultEmailTarget, setResultEmailTarget] = useState(HOST_RESULT_EMAIL);

  const [passwordInput, setPasswordInput] = useState('');
  const [passwordConfirm, setPasswordConfirm] = useState('');
  const [authError, setAuthError] = useState('');
  const [authSubmitting, setAuthSubmitting] = useState(false);

  const [activeTab, setActiveTab] = useState<HostTab>('live');
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'in_progress' | 'submitted'>('all');
  const [scoreboardSetFilter, setScoreboardSetFilter] = useState<string>('all');

  const [attempts, setAttempts] = useState<ExamAttempt[]>([]);
  const [examSets, setExamSets] = useState<ExamSet[]>([]);
  const [answerKeys, setAnswerKeys] = useState<ExamAnswerKey[]>([]);
  const [results, setResults] = useState<ExamResult[]>([]);
  const [loadingData, setLoadingData] = useState(false);
  const [initialDataLoaded, setInitialDataLoaded] = useState(false);
  const [syncingPresets, setSyncingPresets] = useState(false);
  const [customMinutesMap, setCustomMinutesMap] = useState<Record<string, string>>({});
  const [paperMinutesMap, setPaperMinutesMap] = useState<Record<string, string>>({});
  const [adjustingSetId, setAdjustingSetId] = useState<string | null>(null);
  const [extendingId, setExtendingId] = useState<string | null>(null);
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [clearingHistory, setClearingHistory] = useState(false);
  const [sendingTestEmail, setSendingTestEmail] = useState(false);
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [nowMs, setNowMs] = useState<number>(Date.now());
  const [printReport, setPrintReport] = useState<ResultReportPayload | null>(null);

  const isAuthorizedAdminEmail = Boolean(
    user?.email && ADMIN_EMAILS.includes(user.email.toLowerCase()),
  );

  // Live 1-second tick strictly for displaying live countdown of active examinees
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  // Load host portal server status on mount
  useEffect(() => {
    let cancelled = false;
    fetch('/api/host/status')
      .then((r) => r.json())
      .then((data) => {
        if (cancelled) return;
        setNeedsFirstRunSetup(Boolean(data.needsFirstRunSetup));
        setSmtpConfigured(Boolean(data.smtpConfigured));
        if (data.resultEmail) setResultEmailTarget(data.resultEmail);
      })
      .catch(() => {
        if (!cancelled) setAuthError('Unable to reach host verification server.');
      })
      .finally(() => {
        if (!cancelled) setStatusLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError('');
    if (needsFirstRunSetup && passwordInput !== passwordConfirm) {
      setAuthError('Passwords do not match.');
      return;
    }
    setAuthSubmitting(true);
    try {
      const endpoint = needsFirstRunSetup ? '/api/host/claim-password' : '/api/host/login';
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: passwordInput }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.token) {
        setAuthError(data.error || 'Authentication failed.');
        if (data.needsFirstRunSetup) setNeedsFirstRunSetup(true);
        return;
      }
      setHostToken(data.token);
      setNeedsFirstRunSetup(false);
      setPasswordInput('');
      setPasswordConfirm('');
    } catch {
      setAuthError('Network error during host verification.');
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleHostLogout = async () => {
    if (hostToken) {
      await fetch('/api/host/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${hostToken}` },
      }).catch(() => {});
    }
    setHostToken('');
  };

  const syncKeysToServer = useCallback(
    async (keys: ExamAnswerKey[]) => {
      if (!hostToken || keys.length === 0) return;
      await fetch('/api/host/register-keys', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${hostToken}`,
        },
        body: JSON.stringify({
          keys: keys.map((k) => ({
            setId: k.setId,
            setName: k.setName,
            totalQuestions: k.totalQuestions,
            answers: k.answers,
          })),
        }),
      }).catch((err) => console.error('Answer key server sync warning:', err));
    },
    [hostToken],
  );

  const loadHostResources = useCallback(async () => {
    if (!hostToken || !user || !isAuthorizedAdminEmail) return;
    setLoadingData(true);
    try {
      const [sets, keys, res] = await Promise.all([
        fetchAllExamSets(),
        fetchAllAnswerKeys(),
        fetchAllExamResults(),
      ]);
      setExamSets(sets);
      setAnswerKeys(keys);
      setResults(res);
      setInitialDataLoaded(true);
      await syncKeysToServer(keys);
    } catch (err) {
      setNotice({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to load host data from Firebase.',
      });
    } finally {
      setLoadingData(false);
    }
  }, [hostToken, user, isAuthorizedAdminEmail, syncKeysToServer]);

  useEffect(() => {
    loadHostResources();
  }, [loadHostResources]);

  // Automatically publish predefined SET 1 & SET 2 into Firestore if missing (no manual import required)
  const autoSyncedRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!hostToken || !user || !isAuthorizedAdminEmail || !initialDataLoaded || loadingData) {
      return;
    }
    const missing = PREDEFINED_EXAM_SETS.filter(
      (preset) =>
        !examSets.some((s) => s.id === preset.id) && !autoSyncedRef.current.has(preset.id),
    );
    if (missing.length === 0) return;

    missing.forEach((p) => autoSyncedRef.current.add(p.id));
    setSyncingPresets(true);

    (async () => {
      const publishedNames: string[] = [];
      const newKeys: ExamAnswerKey[] = [];
      try {
        for (const preset of missing) {
          const resp = await fetch(`/api/host/builtin-sets/${encodeURIComponent(preset.id)}/key`, {
            headers: { Authorization: `Bearer ${hostToken}` },
          });
          if (!resp.ok) {
            throw new Error(`Could not load predefined answer key for ${preset.setName}.`);
          }
          const keyData = (await resp.json()) as { answers: Record<string, number> };
          const { answerKey } = await publishPreparedExamSet({
            setId: preset.id,
            createdByUid: user.uid,
            title: preset.title,
            setName: preset.setName,
            description: preset.description,
            durationMinutes: preset.durationMinutes,
            questions: preset.questions,
            answers: keyData.answers,
          });
          publishedNames.push(preset.setName);
          newKeys.push(answerKey);
        }
        if (newKeys.length > 0) {
          await syncKeysToServer(newKeys);
          await loadHostResources();
          setNotice({
            type: 'ok',
            text: `Predefined exam paper${publishedNames.length > 1 ? 's' : ''} (${publishedNames.join(' & ')}) automatically published live for candidates.`,
          });
        }
      } catch (err) {
        missing.forEach((p) => autoSyncedRef.current.delete(p.id));
        setNotice({
          type: 'err',
          text:
            err instanceof Error
              ? err.message
              : 'Failed to auto-publish predefined exam sets.',
        });
      } finally {
        setSyncingPresets(false);
      }
    })();
  }, [
    hostToken,
    user,
    isAuthorizedAdminEmail,
    initialDataLoaded,
    loadingData,
    examSets,
    syncKeysToServer,
    loadHostResources,
  ]);

  // Real-time Firestore listener for ALL live exam attempts
  useEffect(() => {
    if (!hostToken || !authReady || !user || !isAuthorizedAdminEmail) return;
    const q = query(collection(db, 'examAttempts'), limit(200));
    const unsubscribe = onSnapshot(
      q,
      (snap) => {
        const list = snap.docs
          .map((d) => ({ id: d.id, ...(d.data() as Omit<ExamAttempt, 'id'>) }))
          .sort((a, b) => (b.startedAtMs || 0) - (a.startedAtMs || 0));
        setAttempts(list);
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, 'examAttempts');
      },
    );
    return unsubscribe;
  }, [hostToken, authReady, user, isAuthorizedAdminEmail]);

  // Automatically grade any submitted attempt whose host-only result doc hasn't been created yet
  const gradingRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!hostToken || !isAuthorizedAdminEmail || answerKeys.length === 0) return;
    const keyBySet = new Map(answerKeys.map((k) => [k.setId, k]));
    const existingResultIds = new Set(results.map((r) => r.attemptId));

    const toGrade = attempts.filter(
      (a) =>
        (a.status === 'submitted' || a.status === 'time_up') &&
        !existingResultIds.has(a.id) &&
        !gradingRef.current.has(a.id) &&
        keyBySet.has(a.setId),
    );

    if (toGrade.length === 0) return;

    toGrade.forEach(async (att) => {
      gradingRef.current.add(att.id);
      const key = keyBySet.get(att.setId);
      if (!key) return;
      try {
        const saved = await saveGradedResult({ attempt: att, answerKey: key });
        setResults((prev) => [saved, ...prev.filter((r) => r.attemptId !== saved.attemptId)]);
      } catch (err) {
        console.error('Auto-grading warning:', err);
        gradingRef.current.delete(att.id);
      }
    });
  }, [attempts, answerKeys, results, hostToken, isAuthorizedAdminEmail]);

  const handleExtendTime = async (attempt: ExamAttempt, deltaMins: number) => {
    if (!Number.isFinite(deltaMins) || deltaMins === 0) return;
    setExtendingId(attempt.id);
    setNotice(null);
    try {
      await extendAttemptTime({ attempt, addMinutes: deltaMins });
      const label = deltaMins > 0 ? `+${deltaMins}` : `${deltaMins}`;
      setNotice({
        type: 'ok',
        text: `${deltaMins > 0 ? 'Extended' : 'Reduced'} ${attempt.candidateName}'s exam time by ${label} minute${Math.abs(deltaMins) > 1 ? 's' : ''} live.`,
      });
      setCustomMinutesMap((prev) => ({ ...prev, [attempt.id]: '' }));
    } catch (err) {
      setNotice({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to adjust time.',
      });
    } finally {
      setExtendingId(null);
    }
  };

  const handleAdjustSetTime = async (examSet: ExamSet, deltaMins: number) => {
    if (!Number.isFinite(deltaMins) || deltaMins === 0) return;
    setAdjustingSetId(examSet.id);
    setNotice(null);
    try {
      const { newDurationMinutes, affectedLiveCount } = await adjustSetTime({
        examSet,
        deltaMinutes: deltaMins,
        activeAttempts: attempts,
      });
      setExamSets((prev) =>
        prev.map((s) => (s.id === examSet.id ? { ...s, durationMinutes: newDurationMinutes } : s)),
      );
      setPaperMinutesMap((prev) => ({ ...prev, [examSet.id]: '' }));
      const sign = deltaMins > 0 ? `+${deltaMins}` : `${deltaMins}`;
      setNotice({
        type: 'ok',
        text: `${examSet.setName} time adjusted (${sign} min → ${newDurationMinutes} min total). Updated ${affectedLiveCount} live candidate${affectedLiveCount === 1 ? '' : 's'}.`,
      });
    } catch (err) {
      setNotice({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to adjust set time.',
      });
    } finally {
      setAdjustingSetId(null);
    }
  };

  const buildReportPayload = (attempt: ExamAttempt, result?: ExamResult): ResultReportPayload => {
    const key = answerKeys.find((k) => k.setId === attempt.setId);
    const breakdown: ResultReportPayload['breakdown'] = [];
    const skippedSet = new Set(attempt.skipped || []);

    if (key) {
      for (let qNum = 1; qNum <= attempt.totalQuestions; qNum++) {
        const k = String(qNum);
        const sel = Object.prototype.hasOwnProperty.call(attempt.responses || {}, k)
          ? attempt.responses[k]
          : null;
        const cor = Object.prototype.hasOwnProperty.call(key.answers || {}, k)
          ? key.answers[k]
          : null;
        let status: 'right' | 'wrong' | 'skipped' | 'unanswered' = 'unanswered';
        if (sel !== null && cor !== null) {
          status = sel === cor ? 'right' : 'wrong';
        } else if (skippedSet.has(qNum)) {
          status = 'skipped';
        }
        breakdown.push({ number: qNum, selectedIndex: sel, correctIndex: cor, status });
      }
    }

    const notVisitedCount =
      result?.notVisitedCount ??
      Math.max(0, attempt.totalQuestions - (attempt.visited?.length || 0));

    return {
      attemptId: attempt.id,
      candidateName: attempt.candidateName,
      candidateEmail: attempt.userEmail,
      setId: attempt.setId,
      setName: attempt.setName,
      examTitle: attempt.examTitle,
      totalQuestions: attempt.totalQuestions,
      attemptedCount: attempt.attemptedCount,
      skippedCount: attempt.skippedCount,
      notVisitedCount,
      rightCount: result ? result.rightCount : null,
      wrongCount: result ? result.wrongCount : null,
      score: result ? result.score : null,
      maxScore: result ? result.maxScore : attempt.totalQuestions,
      percentage: result ? result.percentage : null,
      timeTakenSeconds: attempt.timeTakenSeconds,
      extraMinutes: attempt.extraMinutes,
      autoSubmitted: attempt.autoSubmitted,
      startedAtMs: attempt.startedAtMs,
      submittedAtMs: attempt.submittedAtMs || Date.now(),
      graded: Boolean(result),
      breakdown: breakdown.length > 0 ? breakdown : undefined,
    };
  };

  const handleDownloadPdf = async (attempt: ExamAttempt, result?: ExamResult) => {
    setActionBusyId(attempt.id);
    setNotice(null);
    try {
      const payload = buildReportPayload(attempt, result);
      const resp = await fetch('/api/host/result-pdf', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${hostToken}`,
        },
        body: JSON.stringify(payload),
      });
      if (!resp.ok) throw new Error('Failed to generate PDF.');
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Shilohu_Result_${attempt.candidateName.replace(/[^a-zA-Z0-9]+/g, '_')}_${attempt.setName.replace(/[^a-zA-Z0-9]+/g, '_')}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setNotice({
        type: 'err',
        text: err instanceof Error ? err.message : 'PDF download failed.',
      });
    } finally {
      setActionBusyId(null);
    }
  };

  const handleSendEmail = async (attempt: ExamAttempt, result?: ExamResult) => {
    setActionBusyId(attempt.id);
    setNotice(null);
    try {
      const payload = buildReportPayload(attempt, result);
      const resp = await fetch('/api/host/send-result-email', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${hostToken}`,
        },
        body: JSON.stringify(payload),
      });
      const data = await resp.json();
      if (data.sent) {
        if (result) {
          await markResultEmailStatus(attempt.id, 'sent');
          setResults((prev) =>
            prev.map((r) => (r.attemptId === attempt.id ? { ...r, emailStatus: 'sent' } : r)),
          );
        }
        setNotice({
          type: 'ok',
          text: `PDF result report emailed to ${resultEmailTarget} for ${attempt.candidateName}.`,
        });
      } else if (data.status === 'not_configured') {
        setNotice({
          type: 'err',
          text: `SMTP email is not configured yet. Add SMTP_USER and SMTP_PASS (Gmail App Password) in Render / Secrets, or use Download PDF.`,
        });
      } else {
        if (result) await markResultEmailStatus(attempt.id, 'failed');
        setNotice({ type: 'err', text: data.error || 'Failed to send email.' });
      }
    } catch {
      setNotice({ type: 'err', text: 'Email request failed.' });
    } finally {
      setActionBusyId(null);
    }
  };

  const handlePrintReport = (attempt: ExamAttempt, result?: ExamResult) => {
    setPrintReport(buildReportPayload(attempt, result));
    window.setTimeout(() => {
      window.print();
    }, 150);
  };

  const handleSendTestEmail = async () => {
    setSendingTestEmail(true);
    setNotice(null);
    try {
      const resp = await fetch('/api/host/send-test-email', {
        method: 'POST',
        headers: { Authorization: `Bearer ${hostToken}` },
      });
      const data = await resp.json();
      if (data.sent) {
        setSmtpConfigured(true);
        setNotice({
          type: 'ok',
          text: `Test PDF email delivered to ${resultEmailTarget}. Check your Gmail inbox (and Spam folder just in case).`,
        });
      } else if (data.status === 'not_configured') {
        setSmtpConfigured(false);
        setNotice({
          type: 'err',
          text: `Gmail SMTP is not configured yet. Add SMTP_USER (your Gmail address) and SMTP_PASS (16-character Gmail App Password) in AI Studio Secrets or Render Environment Variables, then retry.`,
        });
      } else {
        setNotice({
          type: 'err',
          text: `Test email failed: ${data.error || 'Unknown SMTP error. Verify SMTP_USER and Gmail App Password.'}`,
        });
      }
    } catch {
      setNotice({ type: 'err', text: 'Unable to reach email test endpoint.' });
    } finally {
      setSendingTestEmail(false);
    }
  };

  const handleDeleteAttempt = async (attemptId: string, candidateName: string) => {
    setDeletingId(attemptId);
    setNotice(null);
    try {
      await deleteAttemptAndResult(attemptId);
      setAttempts((prev) => prev.filter((a) => a.id !== attemptId));
      setResults((prev) => prev.filter((r) => r.attemptId !== attemptId));
      setNotice({
        type: 'ok',
        text: `Removed exam record for ${candidateName}.`,
      });
    } catch (err) {
      setNotice({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to delete exam record.',
      });
    } finally {
      setDeletingId(null);
    }
  };

  const handleClearAllHistory = async () => {
    setClearingHistory(true);
    setNotice(null);
    try {
      const { deletedAttempts, deletedResults } = await clearAllExamHistory();
      setAttempts([]);
      setResults([]);
      setConfirmClearOpen(false);
      setNotice({
        type: 'ok',
        text: `Cleared exam history (${deletedAttempts} attempt${deletedAttempts === 1 ? '' : 's'} and ${deletedResults} result${deletedResults === 1 ? '' : 's'} removed). Predefined exam papers were kept safe.`,
      });
    } catch (err) {
      setNotice({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to clear exam history.',
      });
    } finally {
      setClearingHistory(false);
    }
  };

  const handleExportCsv = () => {
    const headers = [
      'Candidate Name',
      'Gmail',
      'Set Name',
      'Total Bits',
      'Attempted',
      'Skipped',
      'Not Visited',
      'Right',
      'Wrong',
      'Score',
      'Percentage',
      'Time Taken',
      'Extra Minutes',
      'Submitted At',
      'Mode',
    ];
    const rows = results.map((r) => [
      r.candidateName,
      r.candidateEmail,
      r.setName,
      r.totalQuestions,
      r.attemptedCount,
      r.skippedCount,
      r.notVisitedCount,
      r.rightCount,
      r.wrongCount,
      `${r.score}/${r.maxScore}`,
      `${r.percentage.toFixed(1)}%`,
      formatDurationReadable(r.timeTakenSeconds),
      r.extraMinutes,
      formatIST(r.submittedAtMs),
      r.autoSubmitted ? 'Auto-Submitted' : 'Manual',
    ]);
    const csv = [headers, ...rows]
      .map((line) => line.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(','))
      .join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Shilohu_Grand_Test_Results_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const filteredAttempts = useMemo(() => {
    const term = searchTerm.trim().toLowerCase();
    return attempts.filter((a) => {
      const matchesFilter =
        statusFilter === 'all'
          ? true
          : statusFilter === 'in_progress'
            ? a.status === 'in_progress'
            : a.status === 'submitted' || a.status === 'time_up';
      const matchesSearch =
        !term ||
        a.candidateName.toLowerCase().includes(term) ||
        a.userEmail.toLowerCase().includes(term) ||
        a.setName.toLowerCase().includes(term);
      return matchesFilter && matchesSearch;
    });
  }, [attempts, searchTerm, statusFilter]);

  const resultByAttempt = useMemo(
    () => new Map(results.map((r) => [r.attemptId, r])),
    [results],
  );

  const liveCount = attempts.filter((a) => a.status === 'in_progress').length;
  const submittedCount = attempts.filter(
    (a) => a.status === 'submitted' || a.status === 'time_up',
  ).length;

  const availableSetNames = useMemo(() => {
    const names = new Set<string>();
    examSets.forEach((s) => names.add(s.setName));
    attempts.forEach((a) => names.add(a.setName));
    results.forEach((r) => names.add(r.setName));
    return Array.from(names).sort((a, b) => a.localeCompare(b));
  }, [examSets, attempts, results]);

  const scoreLeaderboard = useMemo(() => {
    const filtered =
      scoreboardSetFilter === 'all'
        ? results
        : results.filter((r) => r.setName === scoreboardSetFilter);
    return [...filtered].sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (a.wrongCount !== b.wrongCount) return a.wrongCount - b.wrongCount;
      return (a.timeTakenSeconds || 0) - (b.timeTakenSeconds || 0);
    });
  }, [results, scoreboardSetFilter]);

  const attemptLeaderboard = useMemo(() => {
    const filtered =
      scoreboardSetFilter === 'all'
        ? attempts
        : attempts.filter((a) => a.setName === scoreboardSetFilter);
    return [...filtered].sort((a, b) => {
      if (b.attemptedCount !== a.attemptedCount) return b.attemptedCount - a.attemptedCount;
      if (a.skippedCount !== b.skippedCount) return a.skippedCount - b.skippedCount;
      return (a.timeTakenSeconds || 0) - (b.timeTakenSeconds || 0);
    });
  }, [attempts, scoreboardSetFilter]);

  const topScoreLeader = scoreLeaderboard[0] || null;
  const topAttemptLeader = attemptLeaderboard[0] || null;
  const topLiveLeader = useMemo(
    () => attemptLeaderboard.find((a) => a.status === 'in_progress') || null,
    [attemptLeaderboard],
  );

  // ------------------------------------------------------------------
  // Gate 1: Host Password Gate
  // ------------------------------------------------------------------
  if (!hostToken) {
    return (
      <div className="min-h-screen shilohu-backdrop flex flex-col items-center justify-center p-4 sm:p-8">
        <div className="w-full max-w-md bg-white/95 backdrop-blur-md rounded-2xl border border-white/70 shadow-2xl p-7 sm:p-8">
          <div className="flex items-center gap-3 mb-5">
            <div className="h-11 w-11 rounded-xl bg-blue-50 text-blue-800 border border-blue-200 flex items-center justify-center">
              <Lock className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h1 className="text-lg font-bold text-slate-900">Host Control Portal</h1>
              <p className="text-xs text-slate-500">{EXAM_BRAND_TITLE}</p>
            </div>
          </div>

          {statusLoading ? (
            <div className="py-8 flex items-center justify-center gap-2 text-sm text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              Checking host security status...
            </div>
          ) : (
            <form onSubmit={handlePasswordSubmit} className="space-y-4">
              {needsFirstRunSetup ? (
                <div className="p-3.5 rounded-lg bg-blue-50 border border-blue-200 text-xs text-blue-900 leading-relaxed">
                  <strong>First-run setup:</strong> Set your host password now to unlock live monitoring. For permanent Render deployment, set{' '}
                  <code className="font-mono">HOST_PASSWORD</code> in your environment variables.
                </div>
              ) : (
                <p className="text-sm text-slate-600">
                  Enter the host password to monitor active candidates, extend exam time live, upload Telugu Word papers, and manage PDF results.
                </p>
              )}

              {authError && (
                <div
                  role="alert"
                  className="px-3.5 py-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800"
                >
                  {authError}
                </div>
              )}

              <div>
                <label
                  htmlFor="host-password-input"
                  className="block text-xs font-semibold text-slate-700 mb-1.5"
                >
                  {needsFirstRunSetup ? 'Create Host Password' : 'Host Password'}
                </label>
                <div className="relative">
                  <KeyRound
                    className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2"
                    aria-hidden="true"
                  />
                  <input
                    id="host-password-input"
                    type="password"
                    required
                    minLength={4}
                    autoFocus
                    value={passwordInput}
                    onChange={(e) => setPasswordInput(e.target.value)}
                    placeholder="Enter host password"
                    className="w-full pl-9 pr-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
              </div>

              {needsFirstRunSetup && (
                <div>
                  <label
                    htmlFor="host-password-confirm"
                    className="block text-xs font-semibold text-slate-700 mb-1.5"
                  >
                    Confirm Host Password
                  </label>
                  <input
                    id="host-password-confirm"
                    type="password"
                    required
                    minLength={4}
                    value={passwordConfirm}
                    onChange={(e) => setPasswordConfirm(e.target.value)}
                    placeholder="Re-enter host password"
                    className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
              )}

              <button
                type="submit"
                disabled={authSubmitting}
                className="w-full flex items-center justify-center gap-2 px-5 py-3 bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold rounded-lg transition-colors"
              >
                {authSubmitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                {needsFirstRunSetup ? 'Set Password & Open Portal' : 'Unlock Host Portal'}
              </button>

              <button
                type="button"
                onClick={onBackToExam}
                className="w-full inline-flex items-center justify-center gap-1.5 py-2 text-xs font-semibold text-slate-600 hover:text-slate-900"
              >
                <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                Back to Examinee Portal
              </button>
            </form>
          )}
        </div>
      </div>
    );
  }

  // ------------------------------------------------------------------
  // Gate 2: Firebase Admin Gmail Check (for Firestore RBAC)
  // ------------------------------------------------------------------
  if (!user || !isAuthorizedAdminEmail) {
    return (
      <div className="min-h-screen shilohu-backdrop flex items-center justify-center p-4 sm:p-8">
        <div className="w-full max-w-md bg-white/95 backdrop-blur-md rounded-2xl border border-white/70 shadow-2xl p-7 text-center">
          <Shield className="h-10 w-10 text-blue-700 mx-auto mb-3" aria-hidden="true" />
          <h1 className="text-lg font-bold text-slate-900 mb-2">
            Verify Host Google Account
          </h1>
          <p className="text-sm text-slate-600 mb-5">
            Host password accepted! Now sign in with your authorized host Gmail (
            <strong>{HOST_RESULT_EMAIL}</strong>) so Firebase allows live monitoring, time extensions, and answer-key management.
          </p>
          {user && !isAuthorizedAdminEmail && (
            <div className="mb-4 p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900">
              Currently signed in as <strong>{user.email}</strong>. Please switch to an authorized host Gmail account.
            </div>
          )}
          <button
            type="button"
            onClick={() => signInWithGoogle()}
            className="w-full px-5 py-3 bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold rounded-lg mb-3"
          >
            Sign in with Host Gmail
          </button>
          <button
            type="button"
            onClick={handleHostLogout}
            className="text-xs font-semibold text-slate-600 hover:text-slate-900"
          >
            Lock Host Portal
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen shilohu-backdrop-light flex flex-col">
      {/* Top Bar */}
      <header className="no-print sticky top-0 z-30 bg-white/95 backdrop-blur-md border-b border-slate-200">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-6">
          <div className="flex items-center gap-3 min-w-0">
            <span className="text-base font-bold text-slate-900 whitespace-nowrap shrink-0">
              Host Portal
            </span>
            <span className="hidden md:inline text-slate-300">/</span>
            <span className="hidden md:inline text-sm text-slate-600 truncate">
              {EXAM_BRAND_TITLE}
            </span>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={onBackToExam}
              className="hidden sm:inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              Exam Page
            </button>
            <button
              type="button"
              onClick={() => {
                handleHostLogout();
                signOutUser();
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 border border-slate-300 rounded-lg hover:bg-red-50 hover:text-red-700 hover:border-red-200 whitespace-nowrap"
            >
              <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
              Lock & Sign Out
            </button>
          </div>
        </div>
      </header>

      {/* Main Container */}
      <main className="no-print flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-7 space-y-6">
        {/* Compact KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white rounded-xl border border-slate-200 p-4">
            <p className="text-xs text-slate-500">Live Writing Now</p>
            <p className="text-2xl font-bold text-blue-800 tabular-nums mt-1">{liveCount}</p>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 p-4">
            <p className="text-xs text-slate-500">Submitted Exams</p>
            <p className="text-2xl font-bold text-emerald-700 tabular-nums mt-1">{submittedCount}</p>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 p-4">
            <p className="text-xs text-slate-500">Exam Papers Ready</p>
            <p className="text-2xl font-bold text-slate-900 tabular-nums mt-1">{examSets.length}</p>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 p-4 flex flex-col justify-between">
            <div>
              <p className="text-xs text-slate-500">Gmail PDF Delivery</p>
              <p className="text-sm font-bold text-slate-900 mt-1 truncate" title={resultEmailTarget}>
                {smtpConfigured ? `Active (${resultEmailTarget})` : 'Needs SMTP Setup'}
              </p>
            </div>
            <button
              type="button"
              onClick={handleSendTestEmail}
              disabled={sendingTestEmail}
              className="mt-2 inline-flex items-center justify-center gap-1.5 px-2.5 py-1 text-[11px] font-semibold text-blue-800 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-md disabled:opacity-50"
            >
              {sendingTestEmail ? (
                <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
              ) : (
                <Mail className="h-3 w-3" aria-hidden="true" />
              )}
              Send Test Email
            </button>
          </div>
        </div>

        {/* Notice Banner */}
        {notice && (
          <div
            role={notice.type === 'err' ? 'alert' : 'status'}
            className={`px-4 py-3 rounded-lg border text-sm flex items-center justify-between gap-4 ${
              notice.type === 'ok'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-red-50 border-red-200 text-red-800'
            }`}
          >
            <span>{notice.text}</span>
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="text-xs font-semibold underline shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* SMTP Guidance (only if unconfigured) */}
        {!smtpConfigured && (
          <div className="px-4 py-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 flex flex-wrap items-center justify-between gap-3">
            <span className="leading-relaxed">
              <strong>Why emails aren't arriving yet:</strong> Set <code className="font-mono">SMTP_USER</code> (sender Gmail) and{' '}
              <code className="font-mono">SMTP_PASS</code> (16-char Gmail App Password) in AI Studio Secrets or Render Environment Variables so PDFs can be mailed automatically to{' '}
              <strong>{resultEmailTarget}</strong>. You can still download or print every PDF report below anytime.
            </span>
            <button
              type="button"
              onClick={handleSendTestEmail}
              disabled={sendingTestEmail}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-amber-950 bg-amber-200/80 hover:bg-amber-200 border border-amber-300 rounded-md whitespace-nowrap disabled:opacity-50"
            >
              {sendingTestEmail && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
              Test Email Now
            </button>
          </div>
        )}

        {/* Auto-sync status indicator */}
        {syncingPresets && (
          <div className="px-4 py-3 rounded-lg bg-blue-50 border border-blue-200 text-xs sm:text-sm text-blue-900 flex items-center gap-2">
            <Loader2 className="h-4 w-4 animate-spin shrink-0" aria-hidden="true" />
            Automatically publishing predefined SET 1 and SET 2 (200 Telugu Bible bits each) to Firebase...
          </div>
        )}

        {/* Workspace Tab Bar */}
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-3">
          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
            <button
              type="button"
              onClick={() => setActiveTab('live')}
              className={`px-4 py-2 text-xs sm:text-sm font-semibold rounded-md transition-colors whitespace-nowrap ${
                activeTab === 'live'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Live Monitor ({attempts.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('scoreboard')}
              className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs sm:text-sm font-semibold rounded-md transition-colors whitespace-nowrap ${
                activeTab === 'scoreboard'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Trophy className="h-3.5 w-3.5 text-amber-600" aria-hidden="true" />
              Scoreboard
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('results')}
              className={`px-4 py-2 text-xs sm:text-sm font-semibold rounded-md transition-colors whitespace-nowrap ${
                activeTab === 'results'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Results & PDF ({results.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('papers')}
              className={`px-4 py-2 text-xs sm:text-sm font-semibold rounded-md transition-colors whitespace-nowrap ${
                activeTab === 'papers'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Exam Papers ({examSets.length})
            </button>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setConfirmClearOpen(true)}
              disabled={attempts.length === 0 && results.length === 0}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-red-700 bg-white border border-red-200 rounded-lg hover:bg-red-50 disabled:opacity-40 whitespace-nowrap"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              Clear History
            </button>
            <button
              type="button"
              onClick={loadHostResources}
              disabled={loadingData}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingData ? 'animate-spin' : ''}`} aria-hidden="true" />
              Refresh
            </button>
          </div>
        </div>

        {/* TAB: Scoreboard (Host-Only Live Attempt & Score Rankings) */}
        {activeTab === 'scoreboard' && (
          <section className="space-y-6">
            {/* Set filter header */}
            <div className="bg-white rounded-xl border border-slate-200 px-5 py-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2">
                  <Trophy className="h-5 w-5 text-amber-600" aria-hidden="true" />
                  Live Scoreboard &amp; Rankings
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  See who is leading by score and who has attempted the most bits in real time (Host only — hidden from examinees).
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => setScoreboardSetFilter('all')}
                  className={`px-3 py-1.5 rounded-md transition-colors whitespace-nowrap ${
                    scoreboardSetFilter === 'all'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  All Sets
                </button>
                {availableSetNames.map((setName) => (
                  <button
                    key={setName}
                    type="button"
                    onClick={() => setScoreboardSetFilter(setName)}
                    className={`px-3 py-1.5 rounded-md transition-colors whitespace-nowrap ${
                      scoreboardSetFilter === setName
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {setName}
                  </button>
                ))}
              </div>
            </div>

            {/* Top Leaders Highlight Cards */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="bg-white rounded-xl border border-amber-200 p-5">
                <div className="flex items-center gap-2 text-xs font-semibold text-amber-800 mb-2">
                  <Trophy className="h-4 w-4 text-amber-600" aria-hidden="true" />
                  Leading by Score
                </div>
                {topScoreLeader ? (
                  <>
                    <p className="text-lg font-bold text-slate-900 truncate">
                      {topScoreLeader.candidateName}
                    </p>
                    <p className="text-xs text-slate-500 mt-0.5 truncate">
                      {topScoreLeader.setName} · {topScoreLeader.candidateEmail}
                    </p>
                    <div className="mt-3 flex items-baseline gap-2">
                      <span className="text-2xl font-bold font-mono text-emerald-700 tabular-nums">
                        {topScoreLeader.score}/{topScoreLeader.maxScore}
                      </span>
                      <span className="text-xs font-semibold text-slate-600 tabular-nums">
                        ({topScoreLeader.percentage.toFixed(1)}%)
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 mt-1 tabular-nums">
                      {topScoreLeader.rightCount} Right · {topScoreLeader.wrongCount} Wrong ·{' '}
                      {formatDurationReadable(topScoreLeader.timeTakenSeconds)}
                    </p>
                  </>
                ) : (
                  <p className="text-sm text-slate-500 mt-2">No graded submissions yet.</p>
                )}
              </div>

              <div className="bg-white rounded-xl border border-blue-200 p-5">
                <div className="flex items-center gap-2 text-xs font-semibold text-blue-800 mb-2">
                  <Target className="h-4 w-4 text-blue-600" aria-hidden="true" />
                  Most Bits Attempted (All)
                </div>
                {topAttemptLeader ? (
                  <>
                    <p className="text-lg font-bold text-slate-900 truncate">
                      {topAttemptLeader.candidateName}
                    </p>
                    <p className="text-xs text-slate-500 mt-0.5 truncate">
                      {topAttemptLeader.setName} ·{' '}
                      {topAttemptLeader.status === 'in_progress' ? 'Writing Live' : 'Submitted'}
                    </p>
                    <div className="mt-3 flex items-baseline gap-2">
                      <span className="text-2xl font-bold font-mono text-blue-800 tabular-nums">
                        {topAttemptLeader.attemptedCount}/{topAttemptLeader.totalQuestions}
                      </span>
                      <span className="text-xs font-semibold text-slate-600 tabular-nums">
                        bits
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 mt-1 tabular-nums">
                      {topAttemptLeader.skippedCount} skipped
                    </p>
                  </>
                ) : (
                  <p className="text-sm text-slate-500 mt-2">No exam attempts yet.</p>
                )}
              </div>

              <div className="bg-white rounded-xl border border-emerald-200 p-5">
                <div className="flex items-center gap-2 text-xs font-semibold text-emerald-800 mb-2">
                  <Award className="h-4 w-4 text-emerald-600" aria-hidden="true" />
                  Leading Live Right Now
                </div>
                {topLiveLeader ? (
                  <>
                    <p className="text-lg font-bold text-slate-900 truncate">
                      {topLiveLeader.candidateName}
                    </p>
                    <p className="text-xs text-slate-500 mt-0.5 truncate">
                      {topLiveLeader.setName} · {topLiveLeader.userEmail}
                    </p>
                    <div className="mt-3 flex items-baseline gap-2">
                      <span className="text-2xl font-bold font-mono text-emerald-700 tabular-nums">
                        {topLiveLeader.attemptedCount}/{topLiveLeader.totalQuestions}
                      </span>
                      <span className="text-xs font-semibold text-slate-600 tabular-nums">
                        attempted live
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 mt-1 tabular-nums">
                      {formatDurationHMS(Math.max(0, Math.floor((topLiveLeader.endsAtMs - nowMs) / 1000)))} left
                    </p>
                  </>
                ) : (
                  <p className="text-sm text-slate-500 mt-2">No candidates actively writing right now.</p>
                )}
              </div>
            </div>

            {/* Side-by-Side Leaderboards */}
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
              {/* Leaderboard 1: Who is Leading by Score */}
              <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
                <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-base font-bold text-slate-900">
                      Score Leaderboard (Who Is Leading)
                    </h3>
                    <p className="text-xs text-slate-500">
                      Ranked by score, then fewest wrong, then fastest time.
                    </p>
                  </div>
                  <span className="text-xs font-semibold text-slate-500 tabular-nums">
                    {scoreLeaderboard.length} graded
                  </span>
                </div>
                {scoreLeaderboard.length === 0 ? (
                  <div className="p-10 text-center text-sm text-slate-500">
                    No submitted exams graded yet. Scores appear here automatically once candidates finish.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                        <tr>
                          <th className="px-4 py-3 w-14">Rank</th>
                          <th className="px-3 py-3">Candidate</th>
                          <th className="px-3 py-3">Set</th>
                          <th className="px-3 py-3 text-right">R / W</th>
                          <th className="px-4 py-3 text-right">Score</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200">
                        {scoreLeaderboard.map((r, idx) => {
                          const rank = idx + 1;
                          const badgeCls =
                            rank === 1
                              ? 'bg-amber-100 text-amber-900 border-amber-300'
                              : rank === 2
                                ? 'bg-slate-200 text-slate-800 border-slate-300'
                                : rank === 3
                                  ? 'bg-orange-100 text-orange-900 border-orange-300'
                                  : 'bg-slate-50 text-slate-600 border-slate-200';
                          return (
                            <tr key={r.attemptId} className="hover:bg-slate-50/70">
                              <td className="px-4 py-3">
                                <span
                                  className={`inline-flex h-7 w-7 items-center justify-center rounded-full border text-xs font-bold tabular-nums ${badgeCls}`}
                                >
                                  {rank}
                                </span>
                              </td>
                              <td className="px-3 py-3">
                                <p className="font-semibold text-slate-900">{r.candidateName}</p>
                                <p className="text-xs text-slate-500 tabular-nums">
                                  {formatDurationReadable(r.timeTakenSeconds)}
                                </p>
                              </td>
                              <td className="px-3 py-3 font-semibold text-blue-900 whitespace-nowrap text-xs">
                                {r.setName}
                              </td>
                              <td className="px-3 py-3 text-right font-mono text-xs tabular-nums whitespace-nowrap">
                                <span className="font-bold text-emerald-700">{r.rightCount}</span>
                                <span className="text-slate-400"> / </span>
                                <span className="font-bold text-red-700">{r.wrongCount}</span>
                              </td>
                              <td className="px-4 py-3 text-right whitespace-nowrap">
                                <p className="font-mono font-bold text-blue-800 tabular-nums">
                                  {r.score}/{r.maxScore}
                                </p>
                                <p className="text-[11px] text-slate-500 tabular-nums">
                                  {r.percentage.toFixed(1)}%
                                </p>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Leaderboard 2: Who Attempted More Bits (Live + Submitted) */}
              <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
                <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-base font-bold text-slate-900">
                      Most Bits Attempted (Live &amp; Submitted)
                    </h3>
                    <p className="text-xs text-slate-500">
                      Updates in real time as examinees answer questions.
                    </p>
                  </div>
                  <span className="text-xs font-semibold text-slate-500 tabular-nums">
                    {attemptLeaderboard.length} total
                  </span>
                </div>
                {attemptLeaderboard.length === 0 ? (
                  <div className="p-10 text-center text-sm text-slate-500">
                    No candidates yet. As soon as someone starts writing, their live rank appears here.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                        <tr>
                          <th className="px-4 py-3 w-14">Rank</th>
                          <th className="px-3 py-3">Candidate</th>
                          <th className="px-3 py-3">Set</th>
                          <th className="px-3 py-3">Status</th>
                          <th className="px-4 py-3 text-right">Attempted</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200">
                        {attemptLeaderboard.map((att, idx) => {
                          const rank = idx + 1;
                          const pct =
                            att.totalQuestions > 0
                              ? Math.round((att.attemptedCount / att.totalQuestions) * 100)
                              : 0;
                          const badgeCls =
                            rank === 1
                              ? 'bg-blue-100 text-blue-900 border-blue-300'
                              : rank === 2
                                ? 'bg-slate-200 text-slate-800 border-slate-300'
                                : rank === 3
                                  ? 'bg-sky-100 text-sky-900 border-sky-300'
                                  : 'bg-slate-50 text-slate-600 border-slate-200';
                          return (
                            <tr key={att.id} className="hover:bg-slate-50/70">
                              <td className="px-4 py-3">
                                <span
                                  className={`inline-flex h-7 w-7 items-center justify-center rounded-full border text-xs font-bold tabular-nums ${badgeCls}`}
                                >
                                  {rank}
                                </span>
                              </td>
                              <td className="px-3 py-3">
                                <p className="font-semibold text-slate-900">{att.candidateName}</p>
                                <p className="text-xs text-slate-500 tabular-nums">
                                  {att.skippedCount} skipped
                                  {(att.penaltyCount || 0) > 0 && (
                                    <span className="ml-1.5 text-red-700 font-semibold">
                                      · -{att.penaltyCount! * 10}m left app
                                    </span>
                                  )}
                                </p>
                              </td>
                              <td className="px-3 py-3 font-semibold text-blue-900 whitespace-nowrap text-xs">
                                {att.setName}
                              </td>
                              <td className="px-3 py-3 whitespace-nowrap">
                                {att.status === 'in_progress' ? (
                                  <span className="inline-flex items-center gap-1 text-xs font-semibold text-blue-700">
                                    <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                                    Live
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
                                    <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                                    Done
                                  </span>
                                )}
                              </td>
                              <td className="px-4 py-3 text-right whitespace-nowrap">
                                <p className="font-mono font-bold text-slate-900 tabular-nums">
                                  {att.attemptedCount}/{att.totalQuestions}
                                </p>
                                <div className="w-20 h-1.5 bg-slate-200 rounded-full ml-auto mt-1 overflow-hidden">
                                  <div
                                    className="h-full bg-blue-600 rounded-full"
                                    style={{ width: `${pct}%` }}
                                  />
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          </section>
        )}

        {/* TAB 1: Live Examinees Monitor */}
        {activeTab === 'live' && (
          <div className="space-y-4">
            {/* Adjust Time for a Particular Set (Expand or Reduce Live) */}
            {examSets.length > 0 && (
              <section className="bg-white rounded-xl border border-slate-200 p-4 sm:p-5">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                  <div>
                    <h2 className="text-sm font-bold text-slate-900">
                      Expand or Reduce Time by Set (Live)
                    </h2>
                    <p className="text-xs text-slate-500">
                      Adjusts the set duration and updates every candidate currently writing that set immediately.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveTab('scoreboard')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-amber-900 bg-amber-50 hover:bg-amber-100 border border-amber-200 rounded-lg whitespace-nowrap"
                  >
                    <Trophy className="h-3.5 w-3.5 text-amber-600" aria-hidden="true" />
                    View Scoreboard
                  </button>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                  {examSets.map((set) => {
                    const liveInSet = attempts.filter(
                      (a) => a.setId === set.id && a.status === 'in_progress',
                    ).length;
                    const busy = adjustingSetId === set.id;
                    const setCustomVal = paperMinutesMap[set.id] || '';
                    const parsedCustom = Math.abs(Math.round(Number(setCustomVal) || 0));

                    return (
                      <div
                        key={set.id}
                        className="flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-lg border border-slate-200 bg-slate-50/70"
                      >
                        <div className="min-w-0">
                          <p className="text-sm font-bold text-blue-900">{set.setName}</p>
                          <p className="text-xs text-slate-600 tabular-nums">
                            {set.durationMinutes} min total · {liveInSet} writing live
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          {[-10, -5].map((m) => (
                            <button
                              key={m}
                              type="button"
                              disabled={busy}
                              onClick={() => handleAdjustSetTime(set, m)}
                              className="px-2 py-1 text-xs font-semibold text-red-800 bg-red-50 hover:bg-red-100 border border-red-200 rounded-md tabular-nums disabled:opacity-50"
                            >
                              {m}m
                            </button>
                          ))}
                          {[5, 10].map((m) => (
                            <button
                              key={m}
                              type="button"
                              disabled={busy}
                              onClick={() => handleAdjustSetTime(set, m)}
                              className="px-2 py-1 text-xs font-semibold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-md tabular-nums disabled:opacity-50"
                            >
                              +{m}m
                            </button>
                          ))}
                          <input
                            type="number"
                            min={1}
                            max={180}
                            value={setCustomVal}
                            onChange={(e) =>
                              setPaperMinutesMap((prev) => ({
                                ...prev,
                                [set.id]: e.target.value,
                              }))
                            }
                            placeholder="min"
                            className="w-12 px-1.5 py-1 text-xs bg-white border border-slate-300 rounded-md tabular-nums"
                          />
                          <button
                            type="button"
                            disabled={busy || parsedCustom < 1}
                            onClick={() => handleAdjustSetTime(set, -parsedCustom)}
                            className="p-1 text-white bg-red-700 hover:bg-red-800 disabled:bg-slate-300 rounded-md"
                            title="Reduce set time by custom minutes"
                            aria-label={`Reduce ${set.setName} time`}
                          >
                            <Minus className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={busy || parsedCustom < 1}
                            onClick={() => handleAdjustSetTime(set, parsedCustom)}
                            className="p-1 text-white bg-emerald-700 hover:bg-emerald-800 disabled:bg-slate-300 rounded-md"
                            title="Expand set time by custom minutes"
                            aria-label={`Expand ${set.setName} time`}
                          >
                            <Plus className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

          <section className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
              <div className="relative w-full sm:w-72">
                <Search
                  className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2"
                  aria-hidden="true"
                />
                <input
                  type="text"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="Search name, Gmail, or set..."
                  className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
              <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg text-xs font-semibold">
                {(['all', 'in_progress', 'submitted'] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setStatusFilter(f)}
                    className={`px-3 py-1.5 rounded-md transition-colors whitespace-nowrap ${
                      statusFilter === f
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {f === 'all' ? 'All' : f === 'in_progress' ? 'Writing Now' : 'Submitted'}
                  </button>
                ))}
              </div>
            </div>

            {filteredAttempts.length === 0 ? (
              <div className="p-12 text-center text-sm text-slate-500">
                <Users className="h-7 w-7 text-slate-300 mx-auto mb-2" aria-hidden="true" />
                No examinees found yet. Once students sign in and click Start Exam, they appear here in real time.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                    <tr>
                      <th className="px-5 py-3">Candidate</th>
                      <th className="px-4 py-3">Set Name</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3 text-right">Attempted</th>
                      <th className="px-4 py-3 text-right">Skipped</th>
                      <th className="px-4 py-3 text-right">Remaining</th>
                      <th className="px-5 py-3 text-right">Extend Time Live</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {filteredAttempts.map((att) => {
                      const remSec =
                        att.status === 'in_progress'
                          ? Math.max(0, Math.floor((att.endsAtMs - nowMs) / 1000))
                          : 0;
                      const pct =
                        att.totalQuestions > 0
                          ? Math.round((att.attemptedCount / att.totalQuestions) * 100)
                          : 0;
                      const isExt = extendingId === att.id;
                      const customVal = customMinutesMap[att.id] || '';

                      return (
                        <tr key={att.id} className="hover:bg-slate-50/70">
                          <td className="px-5 py-3.5">
                            <p className="font-semibold text-slate-900">{att.candidateName}</p>
                            <p className="text-xs text-slate-500">{att.userEmail}</p>
                          </td>
                          <td className="px-4 py-3.5">
                            <span className="font-semibold text-blue-900">{att.setName}</span>
                          </td>
                          <td className="px-4 py-3.5 whitespace-nowrap">
                            {att.status === 'in_progress' ? (
                              <span className="inline-flex items-center gap-1 text-xs font-semibold text-blue-700">
                                <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                                Writing
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
                                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                                {att.autoSubmitted ? 'Time Up (Auto)' : 'Submitted'}
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-3.5 text-right whitespace-nowrap">
                            <p className="font-mono font-semibold text-slate-900 tabular-nums">
                              {att.attemptedCount} / {att.totalQuestions}
                            </p>
                            <div className="w-20 h-1.5 bg-slate-200 rounded-full ml-auto mt-1 overflow-hidden">
                              <div
                                className="h-full bg-blue-600 rounded-full"
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                          </td>
                          <td className="px-4 py-3.5 text-right font-mono tabular-nums text-amber-700 font-semibold">
                            {att.skippedCount}
                          </td>
                          <td className="px-4 py-3.5 text-right whitespace-nowrap">
                            {att.status === 'in_progress' ? (
                              <div>
                                <p
                                  className={`font-mono font-bold tabular-nums ${
                                    remSec <= 600
                                      ? 'text-red-700'
                                      : remSec <= 1200
                                        ? 'text-orange-700'
                                        : remSec <= 1800
                                          ? 'text-yellow-700'
                                          : 'text-slate-900'
                                  }`}
                                >
                                  {formatDurationHMS(remSec)}
                                </p>
                                {att.extraMinutes !== 0 && (
                                  <p
                                    className={`text-[11px] tabular-nums ${
                                      att.extraMinutes > 0 ? 'text-emerald-700' : 'text-red-700'
                                    }`}
                                  >
                                    {att.extraMinutes > 0
                                      ? `+${att.extraMinutes}m extended`
                                      : `${att.extraMinutes}m reduced`}
                                  </p>
                                )}
                                {(att.penaltyCount || 0) > 0 && (
                                  <p className="text-[11px] font-semibold text-red-700 tabular-nums">
                                    −{att.penaltyCount! * 10}m left app ({att.penaltyCount}×)
                                  </p>
                                )}
                              </div>
                            ) : (
                              <div>
                                <span className="font-mono text-xs text-slate-500 tabular-nums">
                                  Took {formatDurationReadable(att.timeTakenSeconds)}
                                </span>
                                {(att.penaltyCount || 0) > 0 && (
                                  <p className="text-[11px] font-semibold text-red-700 tabular-nums">
                                    −{att.penaltyCount! * 10}m penalty ({att.penaltyCount}×)
                                  </p>
                                )}
                              </div>
                            )}
                          </td>
                          <td className="px-5 py-3.5 text-right whitespace-nowrap">
                            <div className="inline-flex items-center justify-end gap-1">
                              {att.status === 'in_progress' ? (
                                <>
                                  {[-10, -5].map((m) => (
                                    <button
                                      key={m}
                                      type="button"
                                      disabled={isExt}
                                      onClick={() => handleExtendTime(att, m)}
                                      className="px-1.5 py-1 text-xs font-semibold text-red-800 bg-red-50 hover:bg-red-100 border border-red-200 rounded-md tabular-nums disabled:opacity-50"
                                      title={`Reduce time by ${Math.abs(m)} minutes`}
                                    >
                                      {m}m
                                    </button>
                                  ))}
                                  {[5, 10].map((m) => (
                                    <button
                                      key={m}
                                      type="button"
                                      disabled={isExt}
                                      onClick={() => handleExtendTime(att, m)}
                                      className="px-1.5 py-1 text-xs font-semibold text-blue-800 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-md tabular-nums disabled:opacity-50"
                                      title={`Extend time by ${m} minutes`}
                                    >
                                      +{m}m
                                    </button>
                                  ))}
                                  <input
                                    type="number"
                                    min={1}
                                    max={180}
                                    value={customVal}
                                    onChange={(e) =>
                                      setCustomMinutesMap((prev) => ({
                                        ...prev,
                                        [att.id]: e.target.value,
                                      }))
                                    }
                                    placeholder="min"
                                    className="w-11 px-1 py-1 text-xs border border-slate-300 rounded-md tabular-nums"
                                  />
                                  <button
                                    type="button"
                                    disabled={isExt || !customVal || Number(customVal) < 1}
                                    onClick={() => handleExtendTime(att, -Math.abs(Number(customVal)))}
                                    className="p-1 text-white bg-red-700 hover:bg-red-800 disabled:bg-slate-300 rounded-md"
                                    aria-label="Reduce custom minutes"
                                    title="Reduce custom minutes"
                                  >
                                    <Minus className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isExt || !customVal || Number(customVal) < 1}
                                    onClick={() => handleExtendTime(att, Math.abs(Number(customVal)))}
                                    className="p-1 text-white bg-blue-700 hover:bg-blue-800 disabled:bg-slate-300 rounded-md"
                                    aria-label="Add custom minutes"
                                    title="Add custom minutes"
                                  >
                                    <Plus className="h-3.5 w-3.5" />
                                  </button>
                                </>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => handleDownloadPdf(att, resultByAttempt.get(att.id))}
                                  disabled={actionBusyId === att.id}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-slate-700 border border-slate-300 rounded-md hover:bg-slate-100"
                                >
                                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                                  PDF
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={deletingId === att.id}
                                onClick={() => handleDeleteAttempt(att.id, att.candidateName)}
                                className="p-1.5 text-slate-400 hover:text-red-700 hover:bg-red-50 rounded-md disabled:opacity-40"
                                title="Delete this exam record"
                                aria-label={`Delete exam record for ${att.candidateName}`}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
          </div>
        )}

        {/* TAB 2: Results & PDF Reports */}
        {activeTab === 'results' && (
          <section className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-bold text-slate-900">
                  Candidate Results (Host Only)
                </h2>
                <p className="text-xs text-slate-500">
                  Examinees cannot see their scores. Official PDFs are delivered to {resultEmailTarget}.
                </p>
              </div>
              <button
                type="button"
                onClick={handleExportCsv}
                disabled={results.length === 0}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap"
              >
                <FileSpreadsheet className="h-3.5 w-3.5" aria-hidden="true" />
                Export CSV
              </button>
            </div>

            {results.length === 0 ? (
              <div className="p-12 text-center text-sm text-slate-500">
                No graded submissions yet. Submitted exams will automatically grade using your answer key and appear here.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                    <tr>
                      <th className="px-5 py-3">Candidate</th>
                      <th className="px-3 py-3">Set</th>
                      <th className="px-3 py-3 text-right">Attempted</th>
                      <th className="px-3 py-3 text-right">Skipped</th>
                      <th className="px-3 py-3 text-right">Right</th>
                      <th className="px-3 py-3 text-right">Wrong</th>
                      <th className="px-3 py-3 text-right">Score</th>
                      <th className="px-3 py-3">Time & Submitted</th>
                      <th className="px-5 py-3 text-right">Report Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {results.map((r) => {
                      const att = attempts.find((a) => a.id === r.attemptId);
                      return (
                        <tr key={r.attemptId} className="hover:bg-slate-50/70">
                          <td className="px-5 py-3.5">
                            <p className="font-semibold text-slate-900">{r.candidateName}</p>
                            <p className="text-xs text-slate-500">{r.candidateEmail}</p>
                          </td>
                          <td className="px-3 py-3.5 font-semibold text-blue-900 whitespace-nowrap">
                            {r.setName}
                          </td>
                          <td className="px-3 py-3.5 text-right font-mono tabular-nums">
                            {r.attemptedCount}
                          </td>
                          <td className="px-3 py-3.5 text-right font-mono tabular-nums text-amber-700">
                            {r.skippedCount}
                          </td>
                          <td className="px-3 py-3.5 text-right font-mono tabular-nums font-bold text-emerald-700">
                            {r.rightCount}
                          </td>
                          <td className="px-3 py-3.5 text-right font-mono tabular-nums font-bold text-red-700">
                            {r.wrongCount}
                          </td>
                          <td className="px-3 py-3.5 text-right whitespace-nowrap">
                            <p className="font-mono font-bold text-blue-800 tabular-nums">
                              {r.score} / {r.maxScore}
                            </p>
                            <p className="text-[11px] text-slate-500 tabular-nums">
                              {r.percentage.toFixed(1)}%
                            </p>
                          </td>
                          <td className="px-3 py-3.5 whitespace-nowrap text-xs text-slate-600 tabular-nums">
                            <p>{formatDurationReadable(r.timeTakenSeconds)}</p>
                            <p className="text-slate-400">{formatIST(r.submittedAtMs)}</p>
                          </td>
                          <td className="px-5 py-3.5 text-right whitespace-nowrap">
                            <div className="inline-flex items-center justify-end gap-1.5">
                              {att && (
                                <>
                                  <button
                                    type="button"
                                    disabled={actionBusyId === r.attemptId}
                                    onClick={() => handleDownloadPdf(att, r)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-slate-700 border border-slate-300 rounded-md hover:bg-slate-100"
                                  >
                                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                                    PDF
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handlePrintReport(att, r)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-slate-700 border border-slate-300 rounded-md hover:bg-slate-100"
                                  >
                                    <Printer className="h-3.5 w-3.5" aria-hidden="true" />
                                    Print
                                  </button>
                                  <button
                                    type="button"
                                    disabled={actionBusyId === r.attemptId}
                                    onClick={() => handleSendEmail(att, r)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-md"
                                  >
                                    <Mail className="h-3.5 w-3.5" aria-hidden="true" />
                                    {r.emailStatus === 'sent' ? 'Resend' : 'Email'}
                                  </button>
                                </>
                              )}
                              <button
                                type="button"
                                disabled={deletingId === r.attemptId}
                                onClick={() => handleDeleteAttempt(r.attemptId, r.candidateName)}
                                className="p-1.5 text-slate-400 hover:text-red-700 hover:bg-red-50 rounded-md disabled:opacity-40"
                                title="Delete this result"
                                aria-label={`Delete result for ${r.candidateName}`}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}

        {/* TAB 3: Exam Papers / Word Upload */}
        {activeTab === 'papers' && (
          <HostPaperManager
            hostUid={user.uid}
            hostToken={hostToken}
            examSets={examSets}
            onSetsChanged={loadHostResources}
            onAnswerKeyPublished={async (key) => {
              setAnswerKeys((prev) => [key, ...prev.filter((k) => k.setId !== key.setId)]);
              await syncKeysToServer([key]);
            }}
          />
        )}
      </main>

      {/* In-App Confirmation Modal for Clear All History */}
      {confirmClearOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="clear-history-title"
          className="no-print fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="w-full max-w-md bg-white rounded-xl border border-slate-200 shadow-2xl p-6 space-y-4">
            <div className="flex items-start gap-3">
              <div className="h-10 w-10 rounded-lg bg-red-50 text-red-700 border border-red-200 flex items-center justify-center shrink-0">
                <Trash2 className="h-5 w-5" aria-hidden="true" />
              </div>
              <div>
                <h2 id="clear-history-title" className="text-base font-bold text-slate-900">
                  Clear All Exam History?
                </h2>
                <p className="text-sm text-slate-600 mt-1">
                  This permanently deletes all <strong>{attempts.length}</strong> candidate attempt
                  {attempts.length === 1 ? '' : 's'} and <strong>{results.length}</strong> graded result
                  {results.length === 1 ? '' : 's'}. Your predefined exam papers (SET 1 &amp; SET 2) and answer keys will remain intact.
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={clearingHistory}
                onClick={() => setConfirmClearOpen(false)}
                className="px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={clearingHistory}
                onClick={handleClearAllHistory}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-red-700 hover:bg-red-800 rounded-lg disabled:opacity-60"
              >
                {clearingHistory && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                Yes, Clear History
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Printable Official Result Sheet (used when host clicks Print) */}
      {printReport && (
        <div className="hidden print-only p-8 bg-white text-slate-900">
          <div className="border-b-2 border-blue-900 pb-4 mb-6 text-center">
            <h1 className="text-2xl font-bold text-blue-900">{printReport.examTitle}</h1>
            <p className="text-sm text-slate-600 mt-1">Official Candidate Result Report</p>
          </div>
          <div className="grid grid-cols-2 gap-4 text-sm mb-6">
            <div><strong>Candidate Name:</strong> {printReport.candidateName}</div>
            <div><strong>Gmail:</strong> {printReport.candidateEmail}</div>
            <div><strong>Exam Set:</strong> {printReport.setName}</div>
            <div><strong>Submission Mode:</strong> {printReport.autoSubmitted ? 'Auto-Submitted' : 'Manual Submit'}</div>
            <div><strong>Time Taken:</strong> {formatDurationReadable(printReport.timeTakenSeconds)}</div>
            <div><strong>Submitted At:</strong> {formatIST(printReport.submittedAtMs)}</div>
          </div>
          <table className="w-full border-collapse border border-slate-300 text-sm mb-6">
            <thead>
              <tr className="bg-slate-100">
                <th className="border border-slate-300 p-2">Total Bits</th>
                <th className="border border-slate-300 p-2">Attempted</th>
                <th className="border border-slate-300 p-2">Skipped</th>
                <th className="border border-slate-300 p-2">Not Visited</th>
                <th className="border border-slate-300 p-2">Right</th>
                <th className="border border-slate-300 p-2">Wrong</th>
                <th className="border border-slate-300 p-2">Score</th>
              </tr>
            </thead>
            <tbody>
              <tr className="text-center font-bold tabular-nums">
                <td className="border border-slate-300 p-2">{printReport.totalQuestions}</td>
                <td className="border border-slate-300 p-2">{printReport.attemptedCount}</td>
                <td className="border border-slate-300 p-2">{printReport.skippedCount}</td>
                <td className="border border-slate-300 p-2">{printReport.notVisitedCount}</td>
                <td className="border border-slate-300 p-2 text-emerald-700">{printReport.rightCount ?? '—'}</td>
                <td className="border border-slate-300 p-2 text-red-700">{printReport.wrongCount ?? '—'}</td>
                <td className="border border-slate-300 p-2 text-blue-900">
                  {printReport.score !== null ? `${printReport.score} / ${printReport.maxScore}` : '—'}
                </td>
              </tr>
            </tbody>
          </table>
          <p className="text-xs text-slate-500 text-center">
            Confidential Host Copy — {resultEmailTarget}
          </p>
        </div>
      )}
    </div>
  );
}
