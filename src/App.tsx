import { useCallback, useEffect, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { doc, getDoc } from 'firebase/firestore';
import { Loader2 } from 'lucide-react';
import { auth, db, testFirestoreConnection } from './firebase';
import {
  createExamAttempt,
  fetchExamQuestions,
} from './services/examService';
import { CongratulationsScreen } from './components/CongratulationsScreen';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ExamineePortal } from './components/ExamineePortal';
import { ExamWorkspace } from './components/ExamWorkspace';
import { HostDashboard } from './components/HostDashboard';
import { WelcomeSplash } from './components/WelcomeSplash';
import {
  EXAM_BRAND_TITLE,
  type ExamAttempt,
  type ExamQuestion,
  type ExamSet,
} from './types';

const ACTIVE_ATTEMPT_KEY = 'shilohu_active_attempt_id';

interface SubmittedSummary {
  candidateName: string;
  setName: string;
  examTitle: string;
  submittedAtMs: number;
  autoSubmitted: boolean;
}

function getRouteFromLocation(): 'home' | 'host' | 'exam' {
  const path = window.location.pathname.toLowerCase();
  if (path === '/host' || path.startsWith('/host/')) return 'host';
  if (path === '/exam' || path.startsWith('/exam/')) return 'exam';
  return 'home';
}

export default function App() {
  const [route, setRoute] = useState<'home' | 'host' | 'exam'>(getRouteFromLocation);
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);

  const [activeAttempt, setActiveAttempt] = useState<ExamAttempt | null>(null);
  const [activeQuestions, setActiveQuestions] = useState<ExamQuestion[]>([]);
  const [resumingAttempt, setResumingAttempt] = useState(false);
  const [submittedSummary, setSubmittedSummary] = useState<SubmittedSummary | null>(null);
  const [showWelcome, setShowWelcome] = useState<boolean>(
    () => getRouteFromLocation() === 'home' && !localStorage.getItem(ACTIVE_ATTEMPT_KEY),
  );

  const navigate = useCallback((next: 'home' | 'host' | 'exam') => {
    const targetPath = next === 'home' ? '/' : `/${next}`;
    if (window.location.pathname !== targetPath) {
      window.history.pushState({}, '', targetPath);
    }
    setRoute(next);
  }, []);

  // Listen to browser back/forward navigation
  useEffect(() => {
    const onPopState = () => setRoute(getRouteFromLocation());
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // Boot Firebase Auth & connection check
  useEffect(() => {
    testFirestoreConnection();
    const unsub = onAuthStateChanged(auth, (firebaseUser) => {
      setUser(firebaseUser);
      setAuthReady(true);
    });
    return unsub;
  }, []);

  // Auto-resume active exam attempt across page refreshes!
  useEffect(() => {
    if (!authReady || !user || route === 'host' || activeAttempt || submittedSummary) return;
    const savedId = localStorage.getItem(ACTIVE_ATTEMPT_KEY);
    if (!savedId) return;

    let cancelled = false;
    setResumingAttempt(true);

    (async () => {
      try {
        const snap = await getDoc(doc(db, 'examAttempts', savedId));
        if (cancelled) return;
        if (!snap.exists()) {
          localStorage.removeItem(ACTIVE_ATTEMPT_KEY);
          if (route === 'exam') navigate('home');
          return;
        }
        const att = { id: snap.id, ...(snap.data() as Omit<ExamAttempt, 'id'>) };
        if (att.userId !== user.uid) {
          localStorage.removeItem(ACTIVE_ATTEMPT_KEY);
          if (route === 'exam') navigate('home');
          return;
        }
        if (att.status === 'submitted' || att.status === 'time_up') {
          localStorage.removeItem(ACTIVE_ATTEMPT_KEY);
          setSubmittedSummary({
            candidateName: att.candidateName,
            setName: att.setName,
            examTitle: att.examTitle,
            submittedAtMs: att.submittedAtMs || Date.now(),
            autoSubmitted: att.autoSubmitted,
          });
          navigate('home');
          return;
        }

        const questions = await fetchExamQuestions(att.setId);
        if (cancelled) return;
        setActiveAttempt(att);
        setActiveQuestions(questions);
        navigate('exam');
      } catch (err) {
        console.error('Resume attempt warning:', err);
        localStorage.removeItem(ACTIVE_ATTEMPT_KEY);
        if (route === 'exam') navigate('home');
      } finally {
        if (!cancelled) setResumingAttempt(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [authReady, user, route, activeAttempt, submittedSummary, navigate]);

  const handleStartExam = async (
    examSet: ExamSet,
    candidateName: string,
    resumeAttempt?: ExamAttempt,
  ) => {
    if (!user?.email) throw new Error('Please sign in with Gmail first.');

    const questions = await fetchExamQuestions(examSet.id);
    if (questions.length === 0) {
      throw new Error('This exam paper does not contain any questions yet.');
    }

    const attempt =
      resumeAttempt ||
      (await createExamAttempt({
        userId: user.uid,
        userEmail: user.email,
        candidateName,
        examSet,
      }));

    localStorage.setItem(ACTIVE_ATTEMPT_KEY, attempt.id);
    setSubmittedSummary(null);
    setActiveAttempt(attempt);
    setActiveQuestions(questions);
    navigate('exam');
  };

  const handleExamSubmitted = useCallback(
    (summary: SubmittedSummary) => {
      localStorage.removeItem(ACTIVE_ATTEMPT_KEY);
      setActiveAttempt(null);
      setActiveQuestions([]);
      setSubmittedSummary(summary);
      navigate('home');
    },
    [navigate],
  );

  const handleReturnHome = () => {
    setSubmittedSummary(null);
    navigate('home');
  };

  return (
    <ErrorBoundary>
      {route === 'host' ? (
        <HostDashboard
          user={user}
          authReady={authReady}
          onBackToExam={() => navigate('home')}
        />
      ) : resumingAttempt ? (
        <div className="min-h-screen shilohu-backdrop flex flex-col items-center justify-center p-6 text-white">
          <Loader2 className="h-8 w-8 animate-spin mb-3" aria-hidden="true" />
          <p className="text-base font-semibold">Resuming your exam...</p>
          <p className="text-xs text-blue-100 mt-1">
            Restoring your saved answers and remaining timer.
          </p>
        </div>
      ) : activeAttempt && activeQuestions.length > 0 ? (
        <ExamWorkspace
          attempt={activeAttempt}
          questions={activeQuestions}
          onSubmitted={handleExamSubmitted}
        />
      ) : submittedSummary ? (
        <CongratulationsScreen
          candidateName={submittedSummary.candidateName}
          setName={submittedSummary.setName}
          examTitle={submittedSummary.examTitle || EXAM_BRAND_TITLE}
          submittedAtMs={submittedSummary.submittedAtMs}
          autoSubmitted={submittedSummary.autoSubmitted}
          onReturnHome={handleReturnHome}
        />
      ) : (
        <>
          {showWelcome && (
            <WelcomeSplash onFinish={() => setShowWelcome(false)} />
          )}
          <ExamineePortal
            user={user}
            authReady={authReady}
            onStartExam={handleStartExam}
            onNavigateHost={() => navigate('host')}
          />
        </>
      )}
    </ErrorBoundary>
  );
}
