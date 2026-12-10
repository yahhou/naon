import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  BookMarked,
  Brain,
  CalendarCheck,
  CheckCircle2,
  HeartPulse,
  PieChart,
  Shield,
  Target,
  TrendingUp,
} from 'lucide-react';
import { TrainingLog, TrainingState, Vocabulary } from '../types';
import { dbService } from '../services/db';
import RadarChart from './RadarChart';
import {
  MASTERED_STREAK,
  RadarAxis,
  StatusInsights,
  TrainingStats,
  computeRadarAxes,
  computeStatusInsights,
  computeTrainingStats,
} from '../services/training';

/**
 * The Status tab: growth at a glance. Pure aggregation (computeTrainingStats)
 * over the training stores; fully offline, empty-state safe, theme-aware.
 *
 * Accuracy (overall correct-answer share) and mastery (consecutive remembered
 * answers) are deliberately separate metrics.
 */

interface StatusViewProps {
  vocabularyList: Vocabulary[];
}

const WINDOW_OPTIONS = [7, 30] as const;
type WindowPreset = (typeof WINDOW_OPTIONS)[number];

const StatusView: React.FC<StatusViewProps> = ({ vocabularyList }) => {
  const [states, setStates] = useState<TrainingState[]>([]);
  const [logs, setLogs] = useState<TrainingLog[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [windowDays, setWindowDays] = useState<WindowPreset>(7);
  const reload = useCallback(async () => {
    const [st, lg] = await Promise.all([
      dbService.getAllTrainingStates(),
      dbService.getAllTrainingLogs(),
    ]);
    setStates(st);
    setLogs(lg);
    setLoaded(true);
  }, []);

  useEffect(() => {
    reload();
  }, [reload]);

  const stats: TrainingStats | null = useMemo(
    () => (loaded ? computeTrainingStats(vocabularyList, states, logs, Date.now(), windowDays) : null),
    [loaded, vocabularyList, states, logs, windowDays],
  );

  const radarAxes: RadarAxis[] = useMemo(
    () => (loaded ? computeRadarAxes(vocabularyList, states, logs, Date.now(), windowDays) : []),
    [loaded, vocabularyList, states, logs, windowDays],
  );

  const insights: StatusInsights | null = useMemo(
    () => (loaded ? computeStatusInsights(logs, Date.now(), windowDays) : null),
    [loaded, logs, windowDays],
  );

  if (!loaded || !stats) {
    return (
      <div className="max-w-3xl mx-auto px-4 py-16 text-center text-sm text-stone-400">
        Loading…
      </div>
    );
  }

  const hasAnyData =
    vocabularyList.length > 0 || states.length > 0 || logs.length > 0;

  if (!hasAnyData) {
    return (
      <div className="max-w-2xl mx-auto px-4 py-16 text-center">
        <div className="text-5xl mb-4">📊</div>
        <h2 className="text-xl font-serif font-bold mb-2">No learning data yet</h2>
        <p className="text-sm text-stone-500 dark:text-stone-400">
          Start reviewing in the Training tab and your growth will show up here.
        </p>
      </div>
    );
  }

  const accuracyPct =
    stats.accuracy !== null ? Math.round(stats.accuracy * 100) : null;
  const maxDaily = Math.max(1, ...stats.dailyCounts.map((d) => d.total));
  const maxMastered = Math.max(1, ...stats.dailyMastered.map((d) => d.mastered));
  const windowTotal = stats.dailyCounts.reduce((s, d) => s + d.total, 0);

  const StatCard: React.FC<{
    icon: React.ReactNode;
    label: string;
    value: React.ReactNode;
    sub?: string;
  }> = ({ icon, label, value, sub }) => (
    <div className="p-4 rounded-xl border border-stone-200/80 dark:border-stone-800 bg-white/80 dark:bg-stone-900/80">
      <div className="flex items-center gap-1.5 text-[11px] uppercase tracking-wide font-mono text-stone-400 mb-2">
        {icon}
        {label}
      </div>
      <div className="text-2xl font-bold font-serif text-stone-800 dark:text-stone-100">{value}</div>
      {sub && <div className="text-[11px] text-stone-400 mt-1">{sub}</div>}
    </div>
  );

  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 py-6 space-y-6">
      {/* Learning health radar (5 ratio axes, theme-aware SVG) */}
      <div className="rounded-xl border border-stone-200/80 dark:border-stone-800 bg-white/80 dark:bg-stone-900/80 p-4">
        <div className="flex items-baseline justify-between mb-1">
          <span className="text-xs font-mono text-stone-400">Overall health</span>
          <span className="text-[11px] text-stone-400">last {windowDays} days + all time</span>
        </div>
        <RadarChart axes={radarAxes} size={280} />
      </div>

      {/* Core counters */}
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
        <StatCard
          icon={<BookMarked className="w-3.5 h-3.5" />}
          label="Registered"
          value={stats.totalVocabulary}
          sub={`Not trained yet: ${stats.totalVocabulary - stats.trainedVocabulary}`}
        />
        <StatCard
          icon={<Brain className="w-3.5 h-3.5" />}
          label="Trained"
          value={stats.trainedVocabulary}
          sub={`Mastered (streak ${MASTERED_STREAK}): ${stats.masteredVocabulary}`}
        />
        <StatCard
          icon={<Target className="w-3.5 h-3.5" />}
          label="Needs review"
          value={stats.needsReviewVocabulary}
          sub="Includes new & overdue"
        />
        <StatCard
          icon={<CheckCircle2 className="w-3.5 h-3.5" />}
          label="Remembered"
          value={stats.totalRemembered}
        />
        <StatCard
          icon={<Activity className="w-3.5 h-3.5" />}
          label="Forgot"
          value={stats.totalForgotten}
        />
        <StatCard
          icon={<PieChart className="w-3.5 h-3.5" />}
          label="Accuracy"
          value={accuracyPct !== null ? `${accuracyPct}%` : '—'}
          sub={`${stats.totalAnswers} answers total`}
        />
      </div>

      {/* Insights: 4 computed metrics      {/* Insights: 4 computed metrics with explicit "Not enough data" */}
      {insights && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <StatCard
            icon={<TrendingUp className="w-3.5 h-3.5" />}
            label="Recent Accuracy"
            value={insights.recentAccuracy.kind === 'value' ? `${Math.round(insights.recentAccuracy.value * 100)}%` : 'Not enough data'}
            sub={insights.recentAccuracy.kind === 'value' ? `last ${windowDays} days` : 'min 5 answers inside the window'}
          />
          <StatCard
            icon={<Shield className="w-3.5 h-3.5" />}
            label="Retention"
            value={insights.retention.kind === 'value' ? `${Math.round(insights.retention.value * 100)}%` : 'Not enough data'}
            sub={insights.retention.kind === 'value' ? 'all answers kept' : 'min 10 answers total'}
          />
          <StatCard
            icon={<CalendarCheck className="w-3.5 h-3.5" />}
            label="Consistency"
            value={insights.consistency.kind === 'value' ? `${Math.round(insights.consistency.value * 100)}%` : 'Not enough data'}
            sub={insights.consistency.kind === 'value' ? `review days / last ${windowDays} days` : 'no answers in the window'}
          />
          <StatCard
            icon={<HeartPulse className="w-3.5 h-3.5" />}
            label="Recovery"
            value={insights.recovery.kind === 'value' ? `${Math.round(insights.recovery.value * 100)}%` : 'Not enough data'}
            sub={insights.recovery.kind === 'value' ? 'remembered after a forgot' : 'min 3 forgot→retry chances'}
          />
        </div>
      )}

      {/* Chart window toggle */}
      <div className="flex items-center justify-between">
        <h3 className="font-serif font-bold text-stone-700 dark:text-stone-200 flex items-center gap-2">
          <TrendingUp className="w-4 h-4 text-amber-500" />
          Learning history
        </h3>
        <div className="flex rounded-lg border border-stone-200 dark:border-stone-800 overflow-hidden text-xs font-mono">
          {WINDOW_OPTIONS.map((w) => (
            <button
              key={w}
              onClick={() => setWindowDays(w)}
              className={`px-3 py-1.5 transition-colors ${
                windowDays === w
                  ? 'bg-amber-500 text-white font-semibold'
                  : 'text-stone-500 hover:bg-stone-100 dark:hover:bg-stone-800'
              }`}
            >
              {w} days
            </button>
          ))}
        </div>
      </div>

      {/* Daily review bar chart */}
      <div className="rounded-xl border border-stone-200/80 dark:border-stone-800 bg-white/80 dark:bg-stone-900/80 p-4">
        <div className="flex items-baseline justify-between mb-3">
          <span className="text-xs font-mono text-stone-400">Daily reviews</span>
          <span className="text-[11px] text-stone-400">{windowTotal} total</span>
        </div>
        {windowTotal === 0 ? (
          <p className="text-xs text-stone-400 py-8 text-center">
            No reviews recorded in this period yet
          </p>
        ) : (
          <div className="flex items-end gap-[3px] h-28">
            {stats.dailyCounts.map((d) => {
              const totalH = (d.total / maxDaily) * 100;
              const rememberedH = d.total > 0 ? (d.remembered / d.total) * totalH : 0;
              return (
                <div
                  key={d.day}
                  className="flex-1 flex flex-col justify-end h-full relative group"
                  title={`${d.day}: ${d.remembered} remembered / ${d.forgotten} forgot`}
                >
                  <div className="flex flex-col justify-end h-full">
                    {d.remembered > 0 && (
                      <div
                        className="chart-bar w-full bg-amber-500/90"
                        style={{ height: `${rememberedH}%` }}
                      />
                    )}
                    {d.forgotten > 0 && (
                      <div
                        className="chart-bar w-full bg-stone-300 dark:bg-stone-600"
                        style={{ height: `${totalH - rememberedH}%` }}
                      />
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
        <div className="flex items-center gap-4 mt-3 text-[10px] font-mono text-stone-400">
          <span className="flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-sm bg-amber-500/90 inline-block" />
            Remembered
          </span>
          <span className="flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-sm bg-stone-300 dark:bg-stone-600 inline-block" />
            Forgot
          </span>
        </div>
      </div>

      {/* Mastery trend */}
      <div className="rounded-xl border border-stone-200/80 dark:border-stone-800 bg-white/80 dark:bg-stone-900/80 p-4">
        <div className="flex items-baseline justify-between mb-3">
          <span className="text-xs font-mono text-stone-400">
            Mastery trend (mastered = {MASTERED_STREAK} remembered in a row)
          </span>
          <span className="text-[11px] text-stone-400">now {stats.masteredVocabulary}</span>
        </div>
        <div className="flex items-end gap-[3px] h-20">
          {stats.dailyMastered.map((d) => (
            <div
              key={d.day}
              className="flex-1 flex items-end h-full"
              title={`${d.day}: ${d.mastered} mastered`}
            >
              <div
                className="chart-bar w-full bg-emerald-500/80 rounded-t-sm"
                style={{ height: `${(d.mastered / maxMastered) * 100}%`, minHeight: d.mastered > 0 ? 3 : 0 }}
              />
            </div>
          ))}
        </div>
        <p className="text-[10px] text-stone-400 mt-3 leading-relaxed">
          Accuracy is the overall correct-answer share; mastery is based on how many
          times in a row you remembered the word. They measure different things.
        </p>
      </div>
    </div>
  );
};

export default StatusView;
