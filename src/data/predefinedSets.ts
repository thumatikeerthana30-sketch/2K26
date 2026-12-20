import { SET_1_METADATA, SET_1_QUESTIONS } from './set1Questions';
import { SET_2_METADATA, SET_2_QUESTIONS } from './set2Questions';
import type { ExamQuestion } from '../types';

export interface PredefinedExamSet {
  id: string;
  setName: string;
  title: string;
  description: string;
  durationMinutes: number;
  totalQuestions: number;
  marksPerQuestion: number;
  questions: ExamQuestion[];
}

export const PREDEFINED_EXAM_SETS: PredefinedExamSet[] = [
  {
    ...SET_1_METADATA,
    questions: SET_1_QUESTIONS,
  },
  {
    ...SET_2_METADATA,
    questions: SET_2_QUESTIONS,
  },
];

export function getPredefinedSetById(setId: string): PredefinedExamSet | undefined {
  return PREDEFINED_EXAM_SETS.find((s) => s.id === setId);
}
