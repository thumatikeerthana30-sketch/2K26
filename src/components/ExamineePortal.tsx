import { useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  ArrowRight,
  BookOpen,
  Clock,
  LogOut,
  Shield,
  CheckCircle2,
  PlayCircle,
  Loader2,
} from 'lucide-react';
import { signInWithGoogle, signOutUser } from '../firebase';
import { fetchActiveExamSets, fetchUserAttempts } from '../services/examService';
import {
  EXAM_BRAND_TITLE,
  formatDurationHMS,
  type ExamAttempt,
  type ExamSet,
} from '../types';

interface ExamineePortalProps {
  user: User | null;
  authReady: boolean;
  onStartExam: (examSet: ExamSet, candidateName: string, resumeAttempt?: ExamAttempt) => Promise<void>;
  onNavigateHost: () => void;
}

export function ExamineePortal({
  user,
  authReady,
  onStartExam,
  onNavigateHost,
}: ExamineePortalProps) {
  const [examSets, setExamSets] = useState<ExamSet[]>([]);
  const [userAttempts, setUserAttempts] = useState<ExamAttempt[]>([]);
  const [loadingSets, setLoadingSets] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [starting, setStarting] = useState(false);
  const [candidateName, setCandidateName] = useState('');
  const [selectedSetId, setSelectedSetId] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    if (user?.displayName && !candidateName) {
      setCandidateName(user.displayName);
    }
  }, [user, candidateName]);

  useEffect(() => {
    if (!authReady || !user) {
      setExamSets([]);
      setUserAttempts([]);
      return;
    }
    let cancelled = false;
    setLoadingSets(true);
    setErrorMsg('');

    Promise.all([fetchActiveExamSets(), fetchUserAttempts(user.uid)])
      .then(([sets, attempts]) => {
        if (cancelled) return;
        setExamSets(sets);
        setUserAttempts(attempts);
        if (sets.length > 0 && !sets.some((s) => s.id === selectedSetId)) {
          setSelectedSetId(sets[0].id);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setErrorMsg('Could not load available exam papers. Please refresh and try again.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingSets(false);
      });

    return () => {
      cancelled = true;
    };
  }, [authReady, user]);

  const handleGoogleSignIn = async () => {
    setSigningIn(true);
    setErrorMsg('');
    try {
      await signInWithGoogle();
    } catch (err) {
      setErrorMsg(
        err instanceof Error && err.message.includes('popup-closed')
          ? 'Sign-in window was closed. Please try again.'
          : 'Google sign-in failed. Please allow popups and try again.',
      );
    } finally {
      setSigningIn(false);
    }
  };

  const normalizedName = candidateName.trim().toLowerCase();
  const selectedSet = examSets.find((s) => s.id === selectedSetId) || null;

  // Match an active in-progress attempt ONLY when the same Gmail AND same candidate name match.
  // Different name with the same Gmail starts a brand-new independent exam attempt!
  const activeAttemptForSet =
    selectedSet && normalizedName
      ? userAttempts.find(
          (a) =>
            a.setId === selectedSet.id &&
            a.status === 'in_progress' &&
            a.candidateName.trim().toLowerCase() === normalizedName,
        )
      : undefined;

  const previousSubmittedCount =
    selectedSet && normalizedName
      ? userAttempts.filter(
          (a) =>
            a.setId === selectedSet.id &&
            (a.status === 'submitted' || a.status === 'time_up') &&
            a.candidateName.trim().toLowerCase() === normalizedName,
        ).length
      : 0;

  const handleBegin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      setErrorMsg('Please sign in with Gmail first.');
      return;
    }
    const cleanName = candidateName.trim();
    if (cleanName.length < 2) {
      setErrorMsg('Please enter your full name before starting the exam.');
      return;
    }
    if (!selectedSet) {
      setErrorMsg('Please choose an exam paper.');
      return;
    }
    setStarting(true);
    setErrorMsg('');
    try {
      await onStartExam(selectedSet, cleanName, activeAttemptForSet);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to start exam. Please try again.',
      );
    } finally {
      setStarting(false);
    }
  };

  return (
    <div className="min-h-screen shilohu-backdrop flex flex-col">
      {/* Clean 3-zone mobile-first header */}
      <header className="w-full px-4 sm:px-10 py-3.5 sm:py-4 flex items-center justify-between gap-4 border-b border-amber-300/25 bg-slate-950/35 backdrop-blur-md">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="h-8 w-8 rounded-lg bg-gradient-to-br from-amber-300 to-amber-500 text-blue-950 flex items-center justify-center shrink-0 shadow-sm">
            <BookOpen className="h-4 w-4" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <span className="block text-sm sm:text-base font-bold tracking-tight text-white truncate">
              SPM 2K26
            </span>
            <span className="block text-[10px] sm:text-xs text-amber-200/90 truncate">
              Shilohu Prayer Hall
            </span>
          </div>
        </div>
        <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-blue-100">
          <a href="#exam-instructions" className="hover:text-amber-200 transition-colors whitespace-nowrap shrink-0">
            Instructions
          </a>
          <a href="#candidate-login" className="hover:text-amber-200 transition-colors whitespace-nowrap shrink-0">
            Exam Login
          </a>
        </nav>
        <button
          type="button"
          onClick={onNavigateHost}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs sm:text-sm font-semibold text-amber-100 border border-amber-300/40 bg-white/5 hover:bg-amber-400/20 rounded-xl transition-colors whitespace-nowrap shrink-0"
        >
          <Shield className="h-3.5 w-3.5" aria-hidden="true" />
          Host Portal
        </button>
      </header>

      {/* Main Top Hero Banner featuring the Shilohu Prayer Hall photo clearly */}
      <section className="relative w-full h-56 sm:h-72 lg:h-80 overflow-hidden bg-slate-900">
        <img
          src="/assets/aistudio/church_08b4d85d.jpg"
          alt="Shilohu Prayer Hall"
          className="w-full h-full object-cover object-center"
        />
        {/* Subtle bottom-only gradient so the church photo stays bright & vivid */}
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-gradient-to-t from-slate-950/80 via-slate-950/15 to-transparent"
        />
        <div className="absolute inset-x-0 bottom-0 px-4 sm:px-10 pb-10 sm:pb-12 max-w-6xl mx-auto">
          <p className="text-[11px] sm:text-xs font-semibold tracking-[0.2em] text-amber-300 uppercase mb-1">
            Welcome to SPM 2K26
          </p>
          <h1 className="text-xl sm:text-3xl lg:text-4xl font-extrabold tracking-tight text-white leading-tight drop-shadow-md [text-wrap:balance]">
            {EXAM_BRAND_TITLE}
          </h1>
        </div>
      </section>

      {/* Main Content — Login card slightly overlaps the hero banner for a clean mobile-first look */}
      <main className="relative z-10 flex-1 flex flex-col items-center px-4 sm:px-6 -mt-6 sm:-mt-8 pb-10 sm:pb-12">
        <div className="w-full max-w-5xl grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-start">
          {/* Hero Details / Instructions Column (Left on desktop, below login on mobile) */}
          <div className="order-2 lg:order-1 lg:col-span-6 lg:pt-12 flex flex-col justify-center text-white">
            <p className="font-telugu text-sm sm:text-lg text-blue-50/95 leading-relaxed mb-5 max-w-xl">
              తెలుగులో ఆన్లైన్ ఆబ్జెక్టివ్ పరీక్ష. మీ Gmail తో లాగిన్ అయి, మీ పేరు మరియు ప్రశ్నపత్రాన్ని ఎంచుకుని పరీక్షను ప్రారంభించండి.
            </p>

            {/* Unboxed Metadata Specs */}
            <div
              id="exam-instructions"
              className="grid grid-cols-3 gap-3 sm:gap-6 border-t border-white/25 pt-5"
            >
              <div>
                <p className="text-[11px] sm:text-xs text-amber-200 mb-0.5">Duration</p>
                <p className="text-base sm:text-lg font-bold text-white tabular-nums">1h 20m</p>
              </div>
              <div>
                <p className="text-[11px] sm:text-xs text-amber-200 mb-0.5">Pattern</p>
                <p className="text-base sm:text-lg font-bold text-white tabular-nums">200 Bits</p>
              </div>
              <div>
                <p className="text-[11px] sm:text-xs text-amber-200 mb-0.5">Per Bit</p>
                <p className="text-base sm:text-lg font-bold text-white tabular-nums">1 Mark</p>
              </div>
            </div>

            <div className="mt-5 space-y-2 text-xs sm:text-sm text-blue-100/95 leading-relaxed max-w-xl bg-slate-950/35 border border-white/15 rounded-xl p-4">
              <p>1. 4 pages with 50 bits each (1–50, 51–100, 101–150, 151–200) and all 200 clickable numbers on the palette.</p>
              <p>2. Multiple candidates can share the same Gmail — just enter each person's Full Name.</p>
              <p>3. Refreshing the page keeps your saved answers and remaining timer safe.</p>
              <p className="text-amber-200 font-medium">4. Stay on the exam screen — switching to another app deducts 10 minutes automatically.</p>
            </div>
          </div>

          {/* Right Login & Paper Selection Panel (First on mobile!) */}
          <div id="candidate-login" className="order-1 lg:order-2 lg:col-span-6 flex items-center">
            <div className="w-full bg-white rounded-2xl border border-white/80 border-t-4 border-t-amber-400 shadow-2xl p-5 sm:p-8">
              <h2 className="text-lg sm:text-xl font-bold text-slate-900 mb-1">
                Candidate Exam Login
              </h2>
              <p className="text-xs sm:text-sm text-slate-600 mb-5">
                Sign in with Gmail, enter your full name, and choose your exam paper.
              </p>

              {errorMsg && (
                <div
                  role="alert"
                  className="mb-4 px-4 py-3 rounded-xl bg-red-50 border border-red-200 text-xs sm:text-sm text-red-800"
                >
                  {errorMsg}
                </div>
              )}

              {!authReady ? (
                <div className="py-10 flex items-center justify-center gap-2 text-sm text-slate-500">
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  Connecting to exam server...
                </div>
              ) : !user ? (
                <div className="space-y-4 py-2">
                  <button
                    type="button"
                    onClick={handleGoogleSignIn}
                    disabled={signingIn}
                    className="w-full min-h-[50px] flex items-center justify-center gap-3 px-5 py-3.5 bg-gradient-to-r from-blue-700 to-indigo-700 hover:from-blue-800 hover:to-indigo-800 disabled:from-blue-400 disabled:to-indigo-400 text-white text-sm font-semibold rounded-xl transition-all shadow-md"
                  >
                    {signingIn ? (
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    ) : (
                      <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
                        <path
                          fill="currentColor"
                          d="M21.35 11.1h-9.17v2.73h6.51c-.33 3.81-3.5 5.44-6.5 5.44C8.36 19.27 5 16.25 5 12c0-4.1 3.2-7.27 7.2-7.27 3.09 0 4.9 1.97 4.9 1.97L19 4.72S16.56 2 12.1 2C6.42 2 2.03 6.8 2.03 12c0 5.05 4.13 10 10.22 10 5.35 0 9.25-3.67 9.25-9.09 0-1.15-.15-1.81-.15-1.81z"
                        />
                      </svg>
                    )}
                    {signingIn ? 'Signing in with Gmail...' : 'Sign in with Gmail'}
                  </button>
                  <p className="text-xs text-slate-500 text-center">
                    Only verified Google/Gmail accounts can start the examination.
                  </p>
                </div>
              ) : (
                <form onSubmit={handleBegin} className="space-y-5">
                  {/* Signed in Gmail */}
                  <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-lg bg-slate-50 border border-slate-200">
                    <div className="min-w-0">
                      <p className="text-xs text-slate-500">Signed in with Gmail</p>
                      <p className="text-sm font-semibold text-slate-900 truncate">
                        {user.email}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => signOutUser()}
                      className="inline-flex items-center gap-1 text-xs font-semibold text-slate-600 hover:text-red-700 whitespace-nowrap shrink-0"
                    >
                      <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                      Switch
                    </button>
                  </div>

                  {/* Full Name */}
                  <div>
                    <label
                      htmlFor="candidate-name-input"
                      className="block text-sm font-semibold text-slate-800 mb-1.5"
                    >
                      Enter Your Full Name
                    </label>
                    <input
                      id="candidate-name-input"
                      type="text"
                      required
                      maxLength={120}
                      value={candidateName}
                      onChange={(e) => setCandidateName(e.target.value)}
                      placeholder="Enter candidate full name"
                      className="w-full px-3.5 py-2.5 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-blue-600"
                    />
                    <p className="text-xs text-slate-500 mt-1">
                      Different people can share this Gmail — just change the name for each candidate.
                    </p>
                  </div>

                  {/* Exam Paper Selection */}
                  <div>
                    <label className="block text-sm font-semibold text-slate-800 mb-2">
                      Choose Exam Paper
                    </label>
                    {loadingSets ? (
                      <div className="py-6 flex items-center justify-center gap-2 text-sm text-slate-500 border border-slate-200 rounded-lg">
                        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                        Loading exam papers...
                      </div>
                    ) : examSets.length === 0 ? (
                      <div className="p-4 rounded-lg border border-dashed border-slate-300 bg-slate-50 text-center">
                        <BookOpen className="h-5 w-5 text-slate-400 mx-auto mb-1.5" aria-hidden="true" />
                        <p className="text-sm font-medium text-slate-700">
                          Exam papers are being prepared
                        </p>
                        <p className="text-xs text-slate-500 mt-1">
                          Open Host Portal once to activate the predefined SET 1 & SET 2 papers.
                        </p>
                      </div>
                    ) : (
                      <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                        {examSets.map((set) => {
                          const isSelected = set.id === selectedSetId;
                          const inProgForName = normalizedName
                            ? userAttempts.find(
                                (a) =>
                                  a.setId === set.id &&
                                  a.status === 'in_progress' &&
                                  a.candidateName.trim().toLowerCase() === normalizedName,
                              )
                            : undefined;
                          const doneForName = normalizedName
                            ? userAttempts.some(
                                (a) =>
                                  a.setId === set.id &&
                                  (a.status === 'submitted' || a.status === 'time_up') &&
                                  a.candidateName.trim().toLowerCase() === normalizedName,
                              )
                            : false;

                          return (
                            <button
                              key={set.id}
                              type="button"
                              onClick={() => setSelectedSetId(set.id)}
                              className={`w-full text-left px-4 py-3 rounded-lg border transition-colors ${
                                isSelected
                                  ? 'border-blue-700 bg-blue-50/70'
                                  : 'border-slate-200 bg-white hover:border-slate-300'
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-semibold text-sm text-slate-900">
                                  {set.setName}
                                </span>
                                {inProgForName ? (
                                  <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-800">
                                    <PlayCircle className="h-3.5 w-3.5" aria-hidden="true" />
                                    Resume ({formatDurationHMS(Math.max(0, (inProgForName.endsAtMs - Date.now()) / 1000))})
                                  </span>
                                ) : doneForName ? (
                                  <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
                                    <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                                    Submitted Earlier
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center gap-1 text-xs text-slate-500 tabular-nums">
                                    <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                                    {set.durationMinutes} min
                                  </span>
                                )}
                              </div>
                              <p className="text-xs text-slate-600 mt-0.5 tabular-nums">
                                {set.totalQuestions} Bits · {set.marksPerQuestion} Mark each · Sections of 50
                              </p>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {previousSubmittedCount > 0 && !activeAttemptForSet && (
                    <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                      <strong>{candidateName.trim()}</strong> already submitted this set earlier. You can still start a new attempt or enter a different person's name.
                    </p>
                  )}

                  {/* Start / Resume CTA */}
                  <button
                    type="submit"
                    disabled={starting || !selectedSet || loadingSets}
                    className="w-full min-h-[50px] flex items-center justify-center gap-2 px-5 py-3.5 bg-gradient-to-r from-blue-700 to-indigo-700 hover:from-blue-800 hover:to-indigo-800 disabled:from-slate-300 disabled:to-slate-300 disabled:text-slate-600 text-white text-sm font-semibold rounded-xl transition-all shadow-md"
                  >
                    {starting ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                        Loading Exam...
                      </>
                    ) : activeAttemptForSet ? (
                      <>
                        Resume Exam
                        <ArrowRight className="h-4 w-4" aria-hidden="true" />
                      </>
                    ) : (
                      <>
                        Start Exam
                        <ArrowRight className="h-4 w-4" aria-hidden="true" />
                      </>
                    )}
                  </button>
                </form>
              )}
            </div>
          </div>
        </div>
      </main>

      <footer className="px-6 py-4 text-center text-xs text-blue-100/80 border-t border-white/10">
        {EXAM_BRAND_TITLE} · Shilohu Prayer Hall Online Examination System
      </footer>
    </div>
  );
}
