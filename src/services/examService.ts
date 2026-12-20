import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import {
  SECTION_SIZE,
  sanitizeId,
  type ExamAnswerKey,
  type ExamAttempt,
  type ExamQuestion,
  type ExamResult,
  type ExamSet,
  type ParsedExamQuestion,
  type ResultEmailStatus,
} from '../types';

export async function fetchActiveExamSets(): Promise<ExamSet[]> {
  const path = 'examSets';
  try {
    const q = query(collection(db, path), where('isActive', '==', true), limit(50));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => ({ id: d.id, ...(d.data() as Omit<ExamSet, 'id'>) }))
      .sort((a, b) => a.setName.localeCompare(b.setName));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function fetchAllExamSets(): Promise<ExamSet[]> {
  const path = 'examSets';
  try {
    const q = query(collection(db, path), limit(50));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => ({ id: d.id, ...(d.data() as Omit<ExamSet, 'id'>) }))
      .sort((a, b) => a.setName.localeCompare(b.setName));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function fetchExamQuestions(setId: string): Promise<ExamQuestion[]> {
  const path = `examSets/${setId}/chunks`;
  try {
    const q = query(collection(db, path), limit(25));
    const snap = await getDocs(q);
    const all: ExamQuestion[] = [];
    snap.docs.forEach((d) => {
      const data = d.data() as { questions?: ExamQuestion[] };
      if (Array.isArray(data.questions)) {
        all.push(...data.questions);
      }
    });
    return all.sort((a, b) => a.number - b.number);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function fetchUserAttempts(userId: string): Promise<ExamAttempt[]> {
  const path = 'examAttempts';
  try {
    const q = query(
      collection(db, path),
      where('userId', '==', userId),
      limit(30),
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({
      id: d.id,
      ...(d.data() as Omit<ExamAttempt, 'id'>),
    }));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function createExamAttempt(params: {
  userId: string;
  userEmail: string;
  candidateName: string;
  examSet: ExamSet;
}): Promise<ExamAttempt> {
  const { userId, userEmail, candidateName, examSet } = params;
  const attemptId = sanitizeId(`att_${userId.slice(0, 16)}_${examSet.id.slice(0, 24)}_${Date.now()}`);
  const startedAtMs = Date.now();
  const endsAtMs = startedAtMs + examSet.durationMinutes * 60000;

  const payload = {
    userId,
    userEmail: userEmail.trim().slice(0, 200),
    candidateName: candidateName.trim().slice(0, 120),
    setId: examSet.id,
    setName: examSet.setName.slice(0, 60),
    examTitle: examSet.title.slice(0, 160),
    totalQuestions: examSet.totalQuestions,
    durationMinutes: examSet.durationMinutes,
    extraMinutes: 0,
    startedAtMs,
    endsAtMs,
    status: 'in_progress' as const,
    responses: {},
    skipped: [],
    visited: [1],
    currentQuestion: 1,
    attemptedCount: 0,
    skippedCount: 0,
    visitedCount: 1,
    timeTakenSeconds: 0,
    autoSubmitted: false,
    submittedAtMs: 0,
    emailSent: false,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  const path = `examAttempts/${attemptId}`;
  try {
    await setDoc(doc(db, 'examAttempts', attemptId), payload);
    return {
      id: attemptId,
      ...payload,
      createdAt: startedAtMs,
      updatedAt: startedAtMs,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function saveAttemptProgress(params: {
  attemptId: string;
  responses: Record<string, number>;
  skipped: number[];
  visited: number[];
  currentQuestion: number;
  timeTakenSeconds: number;
}): Promise<void> {
  const path = `examAttempts/${params.attemptId}`;
  const cleanSkipped = Array.from(new Set(params.skipped)).slice(0, 500);
  const cleanVisited = Array.from(new Set(params.visited)).slice(0, 500);
  try {
    await updateDoc(doc(db, 'examAttempts', params.attemptId), {
      responses: params.responses,
      skipped: cleanSkipped,
      visited: cleanVisited,
      currentQuestion: Math.max(1, params.currentQuestion),
      attemptedCount: Object.keys(params.responses).length,
      skippedCount: cleanSkipped.length,
      visitedCount: cleanVisited.length,
      timeTakenSeconds: Math.max(0, Math.floor(params.timeTakenSeconds)),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function finalizeExamAttempt(params: {
  attemptId: string;
  responses: Record<string, number>;
  skipped: number[];
  visited: number[];
  currentQuestion: number;
  timeTakenSeconds: number;
  autoSubmitted: boolean;
  submittedAtMs: number;
}): Promise<void> {
  const path = `examAttempts/${params.attemptId}`;
  const cleanSkipped = Array.from(new Set(params.skipped)).slice(0, 500);
  const cleanVisited = Array.from(new Set(params.visited)).slice(0, 500);
  try {
    await updateDoc(doc(db, 'examAttempts', params.attemptId), {
      responses: params.responses,
      skipped: cleanSkipped,
      visited: cleanVisited,
      currentQuestion: Math.max(1, params.currentQuestion),
      attemptedCount: Object.keys(params.responses).length,
      skippedCount: cleanSkipped.length,
      visitedCount: cleanVisited.length,
      timeTakenSeconds: Math.max(0, Math.floor(params.timeTakenSeconds)),
      status: params.autoSubmitted ? 'time_up' : 'submitted',
      autoSubmitted: params.autoSubmitted,
      submittedAtMs: params.submittedAtMs,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

// ------------------------------------------------------------------
// Host / Admin Services
// ------------------------------------------------------------------

export async function publishExamSet(params: {
  createdByUid: string;
  title: string;
  setName: string;
  description?: string;
  durationMinutes: number;
  questions: ParsedExamQuestion[];
}): Promise<{ setId: string; answerKey: ExamAnswerKey }> {
  const { createdByUid, title, setName, description, durationMinutes, questions } = params;
  const setId = sanitizeId(`set_${setName.toLowerCase()}_${Date.now().toString(36)}`);

  const orderedQuestions = questions.map((q, idx) => ({
    number: idx + 1,
    text: q.text.trim(),
    options: q.options.map((o) => o.trim()),
    correctIndex: q.correctIndex,
  }));

  const chunkCount = Math.ceil(orderedQuestions.length / SECTION_SIZE);
  const answerMap: Record<string, number> = {};
  orderedQuestions.forEach((q) => {
    if (q.correctIndex >= 0 && q.correctIndex < q.options.length) {
      answerMap[String(q.number)] = q.correctIndex;
    }
  });

  try {
    const batch = writeBatch(db);

    const setRef = doc(db, 'examSets', setId);
    batch.set(setRef, {
      title: title.trim().slice(0, 160),
      setName: setName.trim().slice(0, 60),
      description: (description || '').trim().slice(0, 400),
      durationMinutes: Math.max(1, Math.min(300, Math.round(durationMinutes))),
      totalQuestions: orderedQuestions.length,
      chunkCount,
      marksPerQuestion: 1,
      isActive: true,
      createdByUid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    await batch.commit();

    // Write chunks (50 bits per doc, WITHOUT answer keys) + host-only answer key
    const subBatch = writeBatch(db);
    for (let i = 0; i < chunkCount; i++) {
      const slice = orderedQuestions
        .slice(i * SECTION_SIZE, (i + 1) * SECTION_SIZE)
        .map(({ number, text, options }) => ({ number, text, options }));
      const chunkRef = doc(db, 'examSets', setId, 'chunks', `chunk_${i}`);
      subBatch.set(chunkRef, {
        setId,
        chunkIndex: i,
        questions: slice,
        updatedAt: serverTimestamp(),
      });
    }

    const answerKeyRef = doc(db, 'examAnswerKeys', setId);
    subBatch.set(answerKeyRef, {
      setId,
      setName: setName.trim().slice(0, 60),
      totalQuestions: orderedQuestions.length,
      answers: answerMap,
      updatedAt: serverTimestamp(),
    });

    await subBatch.commit();

    return {
      setId,
      answerKey: {
        setId,
        setName: setName.trim().slice(0, 60),
        totalQuestions: orderedQuestions.length,
        answers: answerMap,
      },
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `examSets/${setId}`);
  }
}

export async function publishPreparedExamSet(params: {
  setId: string;
  createdByUid: string;
  title: string;
  setName: string;
  description?: string;
  durationMinutes: number;
  questions: ExamQuestion[];
  answers: Record<string, number>;
}): Promise<{ setId: string; answerKey: ExamAnswerKey }> {
  const { setId, createdByUid, title, setName, description, durationMinutes, questions, answers } =
    params;
  const safeId = sanitizeId(setId);
  const orderedQuestions = questions.map((q, idx) => ({
    number: idx + 1,
    text: q.text.trim(),
    options: q.options.map((o) => o.trim()),
  }));
  const chunkCount = Math.ceil(orderedQuestions.length / SECTION_SIZE);

  try {
    const setRef = doc(db, 'examSets', safeId);
    await setDoc(setRef, {
      title: title.trim().slice(0, 160),
      setName: setName.trim().slice(0, 60),
      description: (description || '').trim().slice(0, 400),
      durationMinutes: Math.max(1, Math.min(300, Math.round(durationMinutes))),
      totalQuestions: orderedQuestions.length,
      chunkCount,
      marksPerQuestion: 1,
      isActive: true,
      createdByUid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    const subBatch = writeBatch(db);
    for (let i = 0; i < chunkCount; i++) {
      const slice = orderedQuestions.slice(i * SECTION_SIZE, (i + 1) * SECTION_SIZE);
      const chunkRef = doc(db, 'examSets', safeId, 'chunks', `chunk_${i}`);
      subBatch.set(chunkRef, {
        setId: safeId,
        chunkIndex: i,
        questions: slice,
        updatedAt: serverTimestamp(),
      });
    }

    const answerKeyRef = doc(db, 'examAnswerKeys', safeId);
    subBatch.set(answerKeyRef, {
      setId: safeId,
      setName: setName.trim().slice(0, 60),
      totalQuestions: orderedQuestions.length,
      answers,
      updatedAt: serverTimestamp(),
    });

    await subBatch.commit();

    return {
      setId: safeId,
      answerKey: {
        setId: safeId,
        setName: setName.trim().slice(0, 60),
        totalQuestions: orderedQuestions.length,
        answers,
      },
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `examSets/${safeId}`);
  }
}

export async function toggleExamSetActive(setId: string, isActive: boolean): Promise<void> {
  const path = `examSets/${setId}`;
  try {
    await updateDoc(doc(db, 'examSets', setId), {
      isActive,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteExamSet(setId: string): Promise<void> {
  const path = `examSets/${setId}`;
  try {
    const chunksSnap = await getDocs(collection(db, 'examSets', setId, 'chunks'));
    const batch = writeBatch(db);
    chunksSnap.docs.forEach((d) => batch.delete(d.ref));
    batch.delete(doc(db, 'examAnswerKeys', setId));
    batch.delete(doc(db, 'examSets', setId));
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function fetchAllAnswerKeys(): Promise<ExamAnswerKey[]> {
  const path = 'examAnswerKeys';
  try {
    const snap = await getDocs(query(collection(db, path), limit(50)));
    return snap.docs.map((d) => d.data() as ExamAnswerKey);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function extendAttemptTime(params: {
  attempt: ExamAttempt;
  addMinutes: number;
}): Promise<{ newEndsAtMs: number; newExtraMinutes: number }> {
  const { attempt, addMinutes } = params;
  const safeDelta = Math.max(-180, Math.min(180, Math.round(addMinutes)));
  const newExtra = Math.max(-180, Math.min(300, (attempt.extraMinutes || 0) + safeDelta));
  const rawBase = safeDelta >= 0 ? Math.max(attempt.endsAtMs, Date.now()) : attempt.endsAtMs;
  const newEndsAtMs = Math.max(attempt.startedAtMs, rawBase + safeDelta * 60000);

  const path = `examAttempts/${attempt.id}`;
  try {
    await updateDoc(doc(db, 'examAttempts', attempt.id), {
      extraMinutes: newExtra,
      endsAtMs: newEndsAtMs,
      updatedAt: serverTimestamp(),
    });
    return { newEndsAtMs, newExtraMinutes: newExtra };
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function adjustSetTime(params: {
  examSet: ExamSet;
  deltaMinutes: number;
  activeAttempts: ExamAttempt[];
}): Promise<{ newDurationMinutes: number; affectedLiveCount: number }> {
  const { examSet, deltaMinutes, activeAttempts } = params;
  const safeDelta = Math.max(-180, Math.min(180, Math.round(deltaMinutes)));
  const newDurationMinutes = Math.max(1, Math.min(300, examSet.durationMinutes + safeDelta));
  const matching = activeAttempts.filter(
    (a) => a.setId === examSet.id && a.status === 'in_progress',
  );

  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'examSets', examSet.id), {
      durationMinutes: newDurationMinutes,
      updatedAt: serverTimestamp(),
    });

    matching.forEach((att) => {
      const newExtra = Math.max(-180, Math.min(300, (att.extraMinutes || 0) + safeDelta));
      const rawBase = safeDelta >= 0 ? Math.max(att.endsAtMs, Date.now()) : att.endsAtMs;
      const newEndsAtMs = Math.max(att.startedAtMs, rawBase + safeDelta * 60000);
      batch.update(doc(db, 'examAttempts', att.id), {
        extraMinutes: newExtra,
        endsAtMs: newEndsAtMs,
        updatedAt: serverTimestamp(),
      });
    });

    await batch.commit();
    return { newDurationMinutes, affectedLiveCount: matching.length };
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `examSets/${examSet.id}`);
  }
}

export async function applyTabSwitchPenalty(params: {
  attemptId: string;
  newEndsAtMs: number;
  penaltyCount: number;
  timeTakenSeconds: number;
}): Promise<void> {
  const path = `examAttempts/${params.attemptId}`;
  try {
    await updateDoc(doc(db, 'examAttempts', params.attemptId), {
      endsAtMs: params.newEndsAtMs,
      penaltyCount: Math.max(0, Math.min(50, Math.round(params.penaltyCount))),
      timeTakenSeconds: Math.max(0, Math.floor(params.timeTakenSeconds)),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function saveGradedResult(params: {
  attempt: ExamAttempt;
  answerKey: ExamAnswerKey;
  emailStatus?: ResultEmailStatus;
}): Promise<ExamResult> {
  const { attempt, answerKey, emailStatus = 'pending' } = params;
  let right = 0;
  let wrong = 0;

  for (let qNum = 1; qNum <= attempt.totalQuestions; qNum++) {
    const k = String(qNum);
    const sel = Object.prototype.hasOwnProperty.call(attempt.responses || {}, k)
      ? attempt.responses[k]
      : null;
    const cor = Object.prototype.hasOwnProperty.call(answerKey.answers || {}, k)
      ? answerKey.answers[k]
      : null;
    if (sel !== null && cor !== null) {
      if (sel === cor) right++;
      else wrong++;
    }
  }

  const maxScore = attempt.totalQuestions;
  const score = right;
  const percentage = maxScore > 0 ? Math.round((score / maxScore) * 1000) / 10 : 0;
  const notVisitedCount = Math.max(0, attempt.totalQuestions - (attempt.visited?.length || 0));

  const docRef = doc(db, 'examResults', attempt.id);
  const existing = await getDoc(docRef);

  const path = `examResults/${attempt.id}`;
  try {
    if (!existing.exists()) {
      await setDoc(docRef, {
        attemptId: attempt.id,
        userId: attempt.userId,
        candidateName: attempt.candidateName,
        candidateEmail: attempt.userEmail,
        setId: attempt.setId,
        setName: attempt.setName,
        examTitle: attempt.examTitle,
        totalQuestions: attempt.totalQuestions,
        attemptedCount: attempt.attemptedCount,
        skippedCount: attempt.skippedCount,
        notVisitedCount,
        rightCount: right,
        wrongCount: wrong,
        score,
        maxScore,
        percentage,
        timeTakenSeconds: attempt.timeTakenSeconds,
        extraMinutes: attempt.extraMinutes,
        autoSubmitted: attempt.autoSubmitted,
        startedAtMs: attempt.startedAtMs,
        submittedAtMs: attempt.submittedAtMs || Date.now(),
        emailStatus,
        gradedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(docRef, {
        rightCount: right,
        wrongCount: wrong,
        score,
        percentage,
        emailStatus: emailStatus === 'pending' ? (existing.data()?.emailStatus || 'pending') : emailStatus,
        updatedAt: serverTimestamp(),
      });
    }

    return {
      attemptId: attempt.id,
      userId: attempt.userId,
      candidateName: attempt.candidateName,
      candidateEmail: attempt.userEmail,
      setId: attempt.setId,
      setName: attempt.setName,
      examTitle: attempt.examTitle,
      totalQuestions: attempt.totalQuestions,
      attemptedCount: attempt.attemptedCount,
      skippedCount: attempt.skippedCount,
      notVisitedCount,
      rightCount: right,
      wrongCount: wrong,
      score,
      maxScore,
      percentage,
      timeTakenSeconds: attempt.timeTakenSeconds,
      extraMinutes: attempt.extraMinutes,
      autoSubmitted: attempt.autoSubmitted,
      startedAtMs: attempt.startedAtMs,
      submittedAtMs: attempt.submittedAtMs || Date.now(),
      emailStatus,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function markResultEmailStatus(
  attemptId: string,
  status: ResultEmailStatus,
): Promise<void> {
  const path = `examResults/${attemptId}`;
  try {
    await updateDoc(doc(db, 'examResults', attemptId), {
      emailStatus: status,
      updatedAt: serverTimestamp(),
    });
    if (status === 'sent') {
      await updateDoc(doc(db, 'examAttempts', attemptId), {
        emailSent: true,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function fetchAllExamResults(): Promise<ExamResult[]> {
  const path = 'examResults';
  try {
    const snap = await getDocs(query(collection(db, path), limit(200)));
    return snap.docs
      .map((d) => d.data() as ExamResult)
      .sort((a, b) => (b.submittedAtMs || 0) - (a.submittedAtMs || 0));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function deleteExamAttempt(attemptId: string): Promise<void> {
  const path = `examAttempts/${attemptId}`;
  try {
    await deleteDoc(doc(db, 'examAttempts', attemptId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function deleteAttemptAndResult(attemptId: string): Promise<void> {
  const path = `examAttempts/${attemptId}`;
  try {
    const batch = writeBatch(db);
    batch.delete(doc(db, 'examAttempts', attemptId));
    batch.delete(doc(db, 'examResults', attemptId));
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function clearAllExamHistory(): Promise<{ deletedAttempts: number; deletedResults: number }> {
  try {
    const [attSnap, resSnap] = await Promise.all([
      getDocs(query(collection(db, 'examAttempts'), limit(400))),
      getDocs(query(collection(db, 'examResults'), limit(400))),
    ]);

    const refs = [...attSnap.docs.map((d) => d.ref), ...resSnap.docs.map((d) => d.ref)];
    // Firestore writeBatch supports up to 500 ops per commit
    for (let i = 0; i < refs.length; i += 400) {
      const batch = writeBatch(db);
      refs.slice(i, i + 400).forEach((ref) => batch.delete(ref));
      await batch.commit();
    }

    return { deletedAttempts: attSnap.size, deletedResults: resSnap.size };
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, 'examAttempts');
  }
}
