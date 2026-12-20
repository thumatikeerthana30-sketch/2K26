import { CheckCircle2, Home } from 'lucide-react';
import { EXAM_BRAND_TITLE, formatIST } from '../types';

interface CongratulationsScreenProps {
  candidateName: string;
  setName: string;
  examTitle?: string;
  submittedAtMs: number;
  autoSubmitted: boolean;
  onReturnHome: () => void;
}

export function CongratulationsScreen({
  candidateName,
  setName,
  examTitle = EXAM_BRAND_TITLE,
  submittedAtMs,
  autoSubmitted,
  onReturnHome,
}: CongratulationsScreenProps) {
  return (
    <div className="min-h-screen shilohu-backdrop flex flex-col items-center justify-center p-4 sm:p-8">
      <div className="w-full max-w-xl bg-white/95 backdrop-blur-sm rounded-2xl border border-white/60 shadow-2xl p-8 sm:p-10 text-center">
        <div className="mx-auto mb-5 flex h-16 w-16 items-center justify-center rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
          <CheckCircle2 className="h-9 w-9" aria-hidden="true" />
        </div>

        <p className="text-xs font-semibold tracking-wider text-blue-800 uppercase mb-2">
          {examTitle}
        </p>

        <h1 className="text-3xl font-bold text-slate-900 tracking-tight mb-1">
          Congratulations!
        </h1>
        <p className="font-telugu text-xl font-semibold text-blue-800 mb-5">
          అభినందనలు, {candidateName}!
        </p>

        <p className="text-sm sm:text-base text-slate-600 leading-relaxed max-w-md mx-auto mb-6">
          {autoSubmitted
            ? 'Your exam time has concluded and your answers have been automatically submitted and recorded safely.'
            : 'Thank you for completing your exam. Your responses have been submitted and recorded safely.'}
        </p>

        <div className="border-t border-b border-slate-200 py-4 mb-7 text-sm text-slate-700 space-y-2">
          <div className="flex items-center justify-between gap-4">
            <span className="text-slate-500">Candidate Name</span>
            <span className="font-semibold text-slate-900 truncate">{candidateName}</span>
          </div>
          <div className="flex items-center justify-between gap-4">
            <span className="text-slate-500">Exam Paper</span>
            <span className="font-semibold text-slate-900">{setName}</span>
          </div>
          <div className="flex items-center justify-between gap-4">
            <span className="text-slate-500">Submitted At</span>
            <span className="font-mono text-xs sm:text-sm text-slate-900 tabular-nums">
              {formatIST(submittedAtMs)}
            </span>
          </div>
        </div>

        <p className="text-xs text-slate-500 mb-7 leading-relaxed">
          Your official examination report has been securely delivered to the exam host.
          Results are kept confidential and will be announced by Shilohu Prayer Hall.
        </p>

        <button
          type="button"
          onClick={onReturnHome}
          className="inline-flex items-center justify-center gap-2 px-6 py-3 bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold rounded-lg transition-colors whitespace-nowrap"
        >
          <Home className="h-4 w-4" aria-hidden="true" />
          Return to Home
        </button>
      </div>
    </div>
  );
}
