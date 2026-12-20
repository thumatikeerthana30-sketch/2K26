import { useEffect, useState } from 'react';
import { BookOpen } from 'lucide-react';
import { EXAM_BRAND_TITLE } from '../types';

interface WelcomeSplashProps {
  onFinish: () => void;
}

export function WelcomeSplash({ onFinish }: WelcomeSplashProps) {
  const [exiting, setExiting] = useState(false);

  useEffect(() => {
    const exitTimer = window.setTimeout(() => setExiting(true), 2400);
    const doneTimer = window.setTimeout(() => onFinish(), 2950);
    return () => {
      window.clearTimeout(exitTimer);
      window.clearTimeout(doneTimer);
    };
  }, [onFinish]);

  const handleSkip = () => {
    if (exiting) return;
    setExiting(true);
    window.setTimeout(() => onFinish(), 320);
  };

  return (
    <div
      role="status"
      aria-live="polite"
      onClick={handleSkip}
      className={`fixed inset-0 z-50 shilohu-backdrop flex flex-col items-center justify-center px-6 text-center select-none cursor-pointer transition-opacity duration-500 ${
        exiting ? 'opacity-0 pointer-events-none' : 'opacity-100'
      }`}
    >
      {/* Subtle warm golden ambient glow behind emblem */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute w-72 h-72 sm:w-96 sm:h-96 rounded-full bg-amber-300/20 blur-3xl welcome-glow"
      />

      <div className="relative flex flex-col items-center max-w-md w-full">
        {/* Emblem */}
        <div className="welcome-pop mb-6 h-20 w-20 sm:h-24 sm:w-24 rounded-3xl bg-gradient-to-br from-amber-300 via-amber-400 to-yellow-500 text-blue-950 shadow-2xl shadow-amber-500/30 ring-4 ring-white/25 flex items-center justify-center">
          <BookOpen className="h-10 w-10 sm:h-12 sm:w-12" aria-hidden="true" />
        </div>

        {/* Welcome Text */}
        <p className="welcome-rise text-xs sm:text-sm font-semibold uppercase tracking-[0.22em] text-amber-200 mb-2">
          Welcome to the Exam of
        </p>

        <h1 className="welcome-rise-delay text-5xl sm:text-6xl font-extrabold tracking-tight text-white drop-shadow-lg">
          SPM <span className="text-amber-300">2K26</span>
        </h1>

        <p className="welcome-rise-delay-2 mt-3 text-xs sm:text-sm font-medium tracking-wide text-blue-100/95">
          {EXAM_BRAND_TITLE}
        </p>

        <p className="welcome-rise-delay-2 font-telugu mt-2 text-sm sm:text-base text-amber-100/90">
          షీలోహు ప్రార్థన మందిరము · ఆన్లైన్ పరీక్ష
        </p>

        {/* Smooth loading progress bar */}
        <div className="welcome-rise-delay-2 mt-8 w-52 sm:w-64 h-1.5 rounded-full bg-white/20 overflow-hidden">
          <div className="h-full rounded-full bg-gradient-to-r from-amber-300 via-yellow-300 to-white welcome-bar" />
        </div>

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            handleSkip();
          }}
          className="mt-6 text-xs font-semibold text-white/75 hover:text-white underline underline-offset-4 transition-colors"
        >
          Tap anywhere to continue
        </button>
      </div>
    </div>
  );
}
