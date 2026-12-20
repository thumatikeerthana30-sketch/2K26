import { useRef, useState } from 'react';
import {
  CheckCircle2,
  Eye,
  EyeOff,
  FileText,
  Loader2,
  Plus,
  Trash2,
  Upload,
} from 'lucide-react';
import mammoth from 'mammoth';
import {
  buildSampleTeluguQuestions,
  parseAnswerKeyText,
  parseDocxToQuestions,
  parseQuestionsFromTextAndHtml,
} from '../utils/docxParser';
import {
  deleteExamSet,
  publishExamSet,
  publishPreparedExamSet,
  toggleExamSetActive,
} from '../services/examService';
import { PREDEFINED_EXAM_SETS, type PredefinedExamSet } from '../data/predefinedSets';
import {
  DEFAULT_DURATION_MINUTES,
  EXAM_BRAND_TITLE,
  optionLabel,
  type ExamAnswerKey,
  type ExamSet,
  type ParsedExamQuestion,
} from '../types';

interface HostPaperManagerProps {
  hostUid: string;
  hostToken: string;
  examSets: ExamSet[];
  onSetsChanged: () => Promise<void>;
  onAnswerKeyPublished: (key: ExamAnswerKey) => Promise<void>;
}

export function HostPaperManager({
  hostUid,
  hostToken,
  examSets,
  onSetsChanged,
  onAnswerKeyPublished,
}: HostPaperManagerProps) {
  const [publishingSetId, setPublishingSetId] = useState<string | null>(null);
  const docxInputRef = useRef<HTMLInputElement | null>(null);
  const keyInputRef = useRef<HTMLInputElement | null>(null);

  const [examTitle, setExamTitle] = useState(EXAM_BRAND_TITLE);
  const [setName, setSetName] = useState('SET A');
  const [durationMinutes, setDurationMinutes] = useState(DEFAULT_DURATION_MINUTES);
  const [description, setDescription] = useState('Telugu Objective Examination (1 Mark per Bit)');
  const [separateKeyText, setSeparateKeyText] = useState('');
  const [parsedQuestions, setParsedQuestions] = useState<ParsedExamQuestion[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [fileName, setFileName] = useState('');
  const [parsing, setParsing] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [busySetId, setBusySetId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const handleDocxSelected = async (file: File | undefined) => {
    if (!file) return;
    setParsing(true);
    setFeedback(null);
    setWarnings([]);
    setFileName(file.name);

    try {
      const lower = file.name.toLowerCase();
      let res;
      if (lower.endsWith('.docx')) {
        res = await parseDocxToQuestions(file, separateKeyText);
      } else {
        const text = await file.text();
        res = parseQuestionsFromTextAndHtml(text, '', separateKeyText);
      }
      setParsedQuestions(res.questions);
      setWarnings(res.warnings);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? `Failed to read Word file: ${err.message}` : 'Failed to read file.',
      });
    } finally {
      setParsing(false);
    }
  };

  const handleKeyFileSelected = async (file: File | undefined) => {
    if (!file) return;
    try {
      let text = '';
      if (file.name.toLowerCase().endsWith('.docx')) {
        const buf = await file.arrayBuffer();
        const out = await mammoth.extractRawText({ arrayBuffer: buf });
        text = out.value || '';
      } else {
        text = await file.text();
      }
      setSeparateKeyText(text);
      if (parsedQuestions.length > 0) {
        const map = parseAnswerKeyText(text);
        setParsedQuestions((prev) =>
          prev.map((q) => {
            const ans = map[String(q.number)];
            return ans !== undefined && ans < q.options.length ? { ...q, correctIndex: ans } : q;
          }),
        );
      }
      setFeedback({ type: 'ok', text: `Loaded answer key from ${file.name}.` });
    } catch {
      setFeedback({ type: 'err', text: 'Could not read answer key file.' });
    }
  };

  const handleApplyPastedKey = async () => {
    if (!separateKeyText.trim() || parsedQuestions.length === 0) return;
    const map = parseAnswerKeyText(separateKeyText);
    let applied = 0;
    setParsedQuestions((prev) =>
      prev.map((q) => {
        const ans = map[String(q.number)];
        if (ans !== undefined && ans < q.options.length) {
          applied++;
          return { ...q, correctIndex: ans };
        }
        return q;
      }),
    );
    setFeedback({ type: 'ok', text: `Applied ${applied} answer(s) from answer key.` });
  };

  const handleLoadSample = () => {
    setParsedQuestions(buildSampleTeluguQuestions());
    setWarnings([]);
    setFileName('Sample Telugu Template (5 Bits)');
    setSetName('SAMPLE SET A');
    setDurationMinutes(80);
    setFeedback({
      type: 'ok',
      text: 'Loaded 5 sample Telugu objective questions. Click "Publish Exam Paper" to test live.',
    });
  };

  const handlePublish = async () => {
    if (!setName.trim()) {
      setFeedback({ type: 'err', text: 'Please enter a Set Name (e.g., SET A).' });
      return;
    }
    if (parsedQuestions.length === 0) {
      setFeedback({ type: 'err', text: 'Please upload a Word document with questions first.' });
      return;
    }
    const missingAnswers = parsedQuestions.filter((q) => q.correctIndex < 0).length;
    if (missingAnswers > 0) {
      setFeedback({
        type: 'err',
        text: `${missingAnswers} question(s) are missing a marked correct answer. Please select the correct option for each bit before publishing.`,
      });
      return;
    }

    setPublishing(true);
    setFeedback(null);
    try {
      const { answerKey } = await publishExamSet({
        createdByUid: hostUid,
        title: examTitle.trim() || EXAM_BRAND_TITLE,
        setName: setName.trim(),
        description,
        durationMinutes,
        questions: parsedQuestions,
      });
      await onAnswerKeyPublished(answerKey);
      await onSetsChanged();
      setParsedQuestions([]);
      setFileName('');
      setSeparateKeyText('');
      setWarnings([]);
      setFeedback({
        type: 'ok',
        text: `Published "${setName.trim()}" (${answerKey.totalQuestions} bits) successfully.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to publish exam paper.',
      });
    } finally {
      setPublishing(false);
    }
  };

  const handleToggleActive = async (set: ExamSet) => {
    setBusySetId(set.id);
    try {
      await toggleExamSetActive(set.id, !set.isActive);
      await onSetsChanged();
    } finally {
      setBusySetId(null);
    }
  };

  const handleDeleteSet = async (set: ExamSet) => {
    setBusySetId(set.id);
    try {
      await deleteExamSet(set.id);
      await onSetsChanged();
      setFeedback({ type: 'ok', text: `Deleted paper "${set.setName}".` });
    } catch {
      setFeedback({ type: 'err', text: `Failed to delete "${set.setName}".` });
    } finally {
      setBusySetId(null);
    }
  };

  const updateQuestionAnswer = (idx: number, correctIndex: number) => {
    setParsedQuestions((prev) => prev.map((q, i) => (i === idx ? { ...q, correctIndex } : q)));
  };

  const removeQuestion = (idx: number) => {
    setParsedQuestions((prev) =>
      prev.filter((_, i) => i !== idx).map((q, i) => ({ ...q, number: i + 1 })),
    );
  };

  const handlePublishPredefined = async (preset: PredefinedExamSet) => {
    setPublishingSetId(preset.id);
    setFeedback(null);
    try {
      const resp = await fetch(`/api/host/builtin-sets/${preset.id}/key`, {
        headers: { Authorization: `Bearer ${hostToken}` },
      });
      if (!resp.ok) throw new Error(`Could not load ${preset.setName} answer key from server.`);
      const keyData = (await resp.json()) as {
        setId: string;
        setName: string;
        totalQuestions: number;
        answers: Record<string, number>;
      };

      const { answerKey } = await publishPreparedExamSet({
        setId: preset.id,
        createdByUid: hostUid,
        title: preset.title,
        setName: preset.setName,
        description: preset.description,
        durationMinutes: preset.durationMinutes,
        questions: preset.questions,
        answers: keyData.answers,
      });
      await onAnswerKeyPublished(answerKey);
      await onSetsChanged();
      setFeedback({
        type: 'ok',
        text: `${preset.setName} (${preset.totalQuestions} Telugu Bits · ${preset.durationMinutes} min) is now LIVE for examinees!`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : `Failed to publish ${preset.setName}.`,
      });
    } finally {
      setPublishingSetId(null);
    }
  };

  return (
    <div className="space-y-8">
      {/* Feedback banner */}
      {feedback && (
        <div
          role={feedback.type === 'err' ? 'alert' : 'status'}
          className={`px-4 py-3 rounded-lg border text-sm ${
            feedback.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-red-50 border-red-200 text-red-800'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* Predefined Question Sets (SET 1 & SET 2) */}
      <section className="bg-white rounded-xl border border-blue-200 p-5 sm:p-6 space-y-4">
        <div>
          <h2 className="text-base font-bold text-slate-900">
            Predefined Exam Sets (No Import Needed)
          </h2>
          <p className="text-xs sm:text-sm text-slate-600 mt-0.5">
            SET 1 and SET 2 (200 Telugu Bible bits each, with verified server-side answer keys) are built in and auto-activated for students.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {PREDEFINED_EXAM_SETS.map((preset) => {
            const isLive = examSets.some((s) => s.id === preset.id);
            const busy = publishingSetId === preset.id;
            return (
              <div
                key={preset.id}
                className="flex items-center justify-between gap-3 p-4 rounded-lg border border-slate-200 bg-slate-50/60"
              >
                <div>
                  <p className="text-sm font-bold text-slate-900">{preset.setName}</p>
                  <p className="text-xs text-slate-600 tabular-nums mt-0.5">
                    {preset.totalQuestions} Bits · {preset.durationMinutes} min · 4 Sections
                  </p>
                </div>
                {isLive ? (
                  <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 whitespace-nowrap">
                    <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                    Live
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => handlePublishPredefined(preset)}
                    disabled={busy}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:bg-blue-400 rounded-lg whitespace-nowrap"
                  >
                    {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                    {busy ? 'Activating...' : 'Activate'}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* Upload Word Document Card */}
      <section className="bg-white rounded-xl border border-slate-200 p-6">
        <div className="flex flex-wrap items-start justify-between gap-4 mb-5">
          <div>
            <h2 className="text-lg font-bold text-slate-900">
              Upload Telugu Question Paper (.docx)
            </h2>
            <p className="text-sm text-slate-600 mt-1">
              Upload Word documents containing up to 200 objective Telugu bits and answers (inline, trailing Answer Key, bolded options, or separate key file).
            </p>
          </div>
          <button
            type="button"
            onClick={handleLoadSample}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-blue-800 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg transition-colors whitespace-nowrap"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            Load Sample Telugu Paper (5 Qs)
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-5">
          <div className="md:col-span-2">
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Exam Name
            </label>
            <input
              type="text"
              value={examTitle}
              onChange={(e) => setExamTitle(e.target.value)}
              maxLength={160}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Set Name (visible to Host & Students)
            </label>
            <input
              type="text"
              value={setName}
              onChange={(e) => setSetName(e.target.value)}
              placeholder="e.g., SET A"
              maxLength={60}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-5">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Duration (Minutes)
            </label>
            <input
              type="number"
              min={1}
              max={300}
              value={durationMinutes}
              onChange={(e) => setDurationMinutes(Number(e.target.value) || 80)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg tabular-nums focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
            <p className="text-xs text-slate-500 mt-1">Default: 80 min (1 hour 20 min)</p>
          </div>
          <div className="md:col-span-2">
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Description (Optional)
            </label>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              maxLength={400}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>
        </div>

        {/* File Pickers */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-5">
          <div className="border-2 border-dashed border-slate-300 rounded-xl p-5 bg-slate-50/70 flex flex-col items-center justify-center text-center">
            <Upload className="h-6 w-6 text-blue-700 mb-2" aria-hidden="true" />
            <p className="text-sm font-semibold text-slate-800">
              {fileName || 'Select Question Paper (.docx or .txt)'}
            </p>
            <p className="text-xs text-slate-500 mt-1 mb-3">
              Supports Telugu Unicode Word documents (up to 200 bits)
            </p>
            <input
              ref={docxInputRef}
              type="file"
              accept=".docx,.txt"
              onChange={(e) => handleDocxSelected(e.target.files?.[0])}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => docxInputRef.current?.click()}
              disabled={parsing}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors"
            >
              {parsing && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
              {parsing ? 'Reading Document...' : 'Choose Word File'}
            </button>
          </div>

          <div className="border border-slate-200 rounded-xl p-4 bg-white flex flex-col">
            <div className="flex items-center justify-between gap-2 mb-2">
              <label className="text-xs font-semibold text-slate-700">
                Optional Separate Answer Key
              </label>
              <button
                type="button"
                onClick={() => keyInputRef.current?.click()}
                className="text-xs font-semibold text-blue-700 hover:underline whitespace-nowrap"
              >
                Upload Key File
              </button>
              <input
                ref={keyInputRef}
                type="file"
                accept=".docx,.txt"
                onChange={(e) => handleKeyFileSelected(e.target.files?.[0])}
                className="hidden"
              />
            </div>
            <textarea
              rows={3}
              value={separateKeyText}
              onChange={(e) => setSeparateKeyText(e.target.value)}
              placeholder={'Paste key if separate:\n1. A  2. B  3. C  4. D'}
              className="w-full flex-1 px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
            <button
              type="button"
              onClick={handleApplyPastedKey}
              disabled={!separateKeyText.trim() || parsedQuestions.length === 0}
              className="mt-2 self-end px-3 py-1.5 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 disabled:opacity-40 rounded-md"
            >
              Apply Key to Preview
            </button>
          </div>
        </div>

        {/* Parser warnings */}
        {warnings.length > 0 && (
          <div className="mb-5 p-3.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-1">
            {warnings.map((w, i) => (
              <p key={i}>{w}</p>
            ))}
          </div>
        )}

        {/* Parsed Preview */}
        {parsedQuestions.length > 0 && (
          <div className="border-t border-slate-200 pt-5">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
              <div>
                <h3 className="text-sm font-bold text-slate-900 tabular-nums">
                  Preview: {parsedQuestions.length} Objective Bits ({Math.ceil(parsedQuestions.length / 50)} Section{Math.ceil(parsedQuestions.length / 50) > 1 ? 's' : ''})
                </h3>
                <p className="text-xs text-slate-500">
                  Answers marked: {parsedQuestions.filter((q) => q.correctIndex >= 0).length} / {parsedQuestions.length}. Correct answers are saved privately for host grading only.
                </p>
              </div>
              <button
                type="button"
                onClick={handlePublish}
                disabled={publishing}
                className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg disabled:bg-emerald-400"
              >
                {publishing ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                )}
                {publishing ? 'Publishing...' : 'Publish Exam Paper'}
              </button>
            </div>

            <div className="max-h-96 overflow-y-auto divide-y divide-slate-200 border border-slate-200 rounded-lg">
              {parsedQuestions.map((q, idx) => (
                <div key={idx} className="p-4 bg-white">
                  <div className="flex items-start justify-between gap-3 mb-2">
                    <p className="font-telugu text-sm font-semibold text-slate-900">
                      {q.number}. {q.text}
                    </p>
                    <button
                      type="button"
                      onClick={() => removeQuestion(idx)}
                      className="text-slate-400 hover:text-red-600 shrink-0"
                      aria-label={`Remove bit ${q.number}`}
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                    {q.options.map((opt, oIdx) => {
                      const isCorrect = q.correctIndex === oIdx;
                      return (
                        <button
                          key={oIdx}
                          type="button"
                          onClick={() => updateQuestionAnswer(idx, oIdx)}
                          className={`text-left px-3 py-1.5 rounded-md border text-xs font-telugu transition-colors ${
                            isCorrect
                              ? 'bg-emerald-50 border-emerald-400 text-emerald-900 font-semibold'
                              : 'bg-slate-50 border-slate-200 text-slate-700 hover:border-slate-300'
                          }`}
                        >
                          {optionLabel(oIdx)}) {opt} {isCorrect ? '✓' : ''}
                        </button>
                      );
                    })}
                  </div>
                  {q.correctIndex < 0 && (
                    <p className="text-xs text-red-600 mt-1.5">
                      Select the correct answer above.
                    </p>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Published Papers List */}
      <section className="bg-white rounded-xl border border-slate-200 overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200">
          <h2 className="text-lg font-bold text-slate-900">Published Exam Papers</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Active sets appear immediately on the examinee login screen.
          </p>
        </div>

        {examSets.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">
            <FileText className="h-6 w-6 text-slate-300 mx-auto mb-2" aria-hidden="true" />
            No exam papers uploaded yet. Upload a Word (.docx) document above or load the sample Telugu template.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                <tr>
                  <th className="px-6 py-3">Set Name</th>
                  <th className="px-4 py-3 text-right">Bits</th>
                  <th className="px-4 py-3 text-right">Duration</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-6 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {examSets.map((set) => (
                  <tr key={set.id} className="hover:bg-slate-50/70">
                    <td className="px-6 py-3.5">
                      <p className="font-semibold text-slate-900">{set.setName}</p>
                      <p className="text-xs text-slate-500 truncate max-w-xs">{set.title}</p>
                    </td>
                    <td className="px-4 py-3.5 text-right font-mono tabular-nums text-slate-700">
                      {set.totalQuestions}
                    </td>
                    <td className="px-4 py-3.5 text-right font-mono tabular-nums text-slate-700">
                      {set.durationMinutes} min
                    </td>
                    <td className="px-4 py-3.5">
                      <span
                        className={`text-xs font-semibold ${
                          set.isActive ? 'text-emerald-700' : 'text-slate-500'
                        }`}
                      >
                        {set.isActive ? 'Active' : 'Hidden'}
                      </span>
                    </td>
                    <td className="px-6 py-3.5 text-right whitespace-nowrap space-x-2">
                      <button
                        type="button"
                        disabled={busySetId === set.id}
                        onClick={() => handleToggleActive(set)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-slate-700 border border-slate-300 rounded-md hover:bg-slate-100"
                      >
                        {set.isActive ? (
                          <>
                            <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                            Hide
                          </>
                        ) : (
                          <>
                            <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                            Show
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        disabled={busySetId === set.id}
                        onClick={() => handleDeleteSet(set)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-red-700 border border-red-200 rounded-md hover:bg-red-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        Delete
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
