import React, { useEffect, useMemo, useState } from 'react';
import { BookMarked } from 'lucide-react';
import { TrainingLog, Vocabulary } from '../types';
import { dbService } from '../services/db';
import {
  CORRECT_COUNT_FOR_GRADE,
  GRADE_ORDER,
  VocabularyGrade,
  computeVocabularyGrades,
} from '../services/training';
import { GRADE_STYLES } from '../utils/gradeStyles';

/**
 * The Status tab: a clean summary of the dictionary and its test grades.
 *
 *  - Registered expressions & words: total count.
 *  - A / B / C / D / E: how many words currently have each grade.
 *
 * A word's grade comes from its correct TEST answers:
 * 1 -> E, 2 -> D, 3 -> C, 4 -> B, 5 or more -> A.
 * A wrong answer gives no grade.
 */

interface StatusViewProps {
  vocabularyList: Vocabulary[];
}

const StatusView: React.FC<StatusViewProps> = ({ vocabularyList }) => {
  const [logs, setLogs] = useState<TrainingLog[]>([]);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    dbService.getAllTrainingLogs().then((rows) => {
      if (cancelled) return;
      setLogs(rows);
      setLoaded(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const gradeCounts = useMemo(() => {
    const counts: Record<VocabularyGrade, number> = { A: 0, B: 0, C: 0, D: 0, E: 0 };
    const grades = computeVocabularyGrades(logs, vocabularyList);
    let graded = 0;
    for (const vocab of vocabularyList) {
      // Every registered word starts at E.
      const grade = grades.get(vocab.id)?.grade ?? 'E';
      counts[grade] += 1;
      graded += 1;
    }
    return { counts, graded };
  }, [logs, vocabularyList]);

  if (!loaded) {
    return (
      <div className="max-w-2xl mx-auto px-4 py-16 text-center text-sm text-stone-400">
        Loading…
      </div>
    );
  }

  const total = vocabularyList.length;

  return (
    <div className="max-w-2xl mx-auto px-4 sm:px-6 py-8 space-y-6">
      {/* Registered words + expressions */}
      <div className="rounded-2xl border border-stone-200/80 dark:border-stone-800 bg-white/80 dark:bg-stone-900/80 p-6 text-center">
        <div className="inline-flex items-center gap-1.5 text-[11px] uppercase tracking-wide font-mono text-stone-400 mb-2">
          <BookMarked className="w-3.5 h-3.5" />
          Registered expressions &amp; words
        </div>
        <div className="text-5xl font-serif font-bold text-stone-800 dark:text-stone-100 tabular-nums">
          {total}
        </div>

      </div>

      {/* Grade counts: A is the top grade */}
      <div className="grid grid-cols-5 gap-2">
        {GRADE_ORDER.map((grade) => {
          const style = GRADE_STYLES[grade];
          return (
            <div key={grade} className={`rounded-xl border p-3 text-center ${style.card}`}>
              <div className={`text-2xl font-serif font-bold ${style.letter}`}>{grade}</div>
              <div className="text-xl font-mono font-semibold text-stone-800 dark:text-stone-100 tabular-nums mt-1">
                {gradeCounts.counts[grade]}
              </div>
              <div className="text-[10px] font-mono text-stone-400 mt-0.5">
                {grade === 'E'
                  ? 'start'
                  : grade === 'A'
                    ? '4+ correct'
                    : `${CORRECT_COUNT_FOR_GRADE[grade]} correct`}
              </div>
            </div>
          );
        })}
      </div>

      <p className="text-[11px] text-stone-400 text-center leading-relaxed">
        Every word starts at E. Correct test answers raise the grade:
        1st D, 2nd C, 3rd B, 4th A. A wrong answer keeps the grade.
      </p>
    </div>
  );
};

export default StatusView;
