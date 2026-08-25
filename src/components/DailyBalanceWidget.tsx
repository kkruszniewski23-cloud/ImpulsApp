import React from "react";
import { motion } from "motion/react";
import { Dumbbell, Brain, Briefcase, AlertCircle, TrendingUp, CheckCircle } from "lucide-react";
import { UserStats } from "../types";
import { calculateLevelData } from "../utils/levelUtils";

export type TaskCategory = 'BODY' | 'MIND' | 'WORK';

export interface Task {
  id: string;
  title: string;
  category: TaskCategory;
  isCompleted: boolean;
}

interface DailyBalanceWidgetProps {
  tasks: Task[];
  stats?: UserStats;
}

export default function DailyBalanceWidget({ tasks = [], stats }: DailyBalanceWidgetProps) {
  // Overall balance score (average of completions, or percentage of total completed)
  const totalTasks = tasks.length;
  const completedTasks = tasks.filter(t => t.isCompleted).length;
  const overallPercentage = totalTasks > 0 ? Math.round((completedTasks / totalTasks) * 100) : 0;

  // Resolve total XP per category from stats with safe fallbacks
  const bodyXp = stats?.totalBodyXp ?? stats?.bodyXp ?? 0;
  const mindXp = stats?.totalMindXp ?? stats?.mindXp ?? 0;
  const workXp = stats?.totalWorkXp ?? stats?.workXp ?? 0;

  // Process level and progress data
  const bodyLevelData = calculateLevelData(bodyXp);
  const mindLevelData = calculateLevelData(mindXp);
  const workLevelData = calculateLevelData(workXp);

  // Visual configuration for categories
  const categoriesConfig = [
    {
      id: 'BODY' as TaskCategory,
      name: "Ciało",
      icon: Dumbbell,
      levelData: bodyLevelData,
      barColor: "bg-gradient-to-r from-orange-500 to-red-500",
      textColor: "text-orange-600",
      badgeColor: "bg-orange-50 text-orange-700 border-orange-100",
      bgLight: "bg-orange-50",
      borderLight: "border-orange-100",
      label: "Sport, zdrowie, regeneracja",
    },
    {
      id: 'MIND' as TaskCategory,
      name: "Umysł",
      icon: Brain,
      levelData: mindLevelData,
      barColor: "bg-gradient-to-r from-blue-500 to-indigo-500",
      textColor: "text-blue-600",
      badgeColor: "bg-blue-50 text-blue-700 border-blue-100",
      bgLight: "bg-blue-50",
      borderLight: "border-blue-100",
      label: "Medytacja, rozwój, refleksja",
    },
    {
      id: 'WORK' as TaskCategory,
      name: "Praca",
      icon: Briefcase,
      levelData: workLevelData,
      barColor: "bg-gradient-to-r from-emerald-500 to-teal-500",
      textColor: "text-emerald-600",
      badgeColor: "bg-emerald-50 text-emerald-700 border-emerald-100",
      bgLight: "bg-emerald-50",
      borderLight: "border-emerald-100",
      label: "Projekty, nauka, zadania",
    }
  ];

  return (
    <div 
      id="daily-balance-widget"
      className="p-6 rounded-[24px] bg-white text-slate-800 shadow-xl border border-slate-100 transition-all duration-300"
    >
      {/* Widget Header */}
      <div className="flex items-center justify-between gap-4 mb-5 pb-3 border-b border-slate-100">
        <div className="text-left">
          <div className="flex items-center gap-2">
            <TrendingUp className="w-5 h-5 text-indigo-600" />
            <h3 className="text-sm font-black uppercase tracking-wider text-slate-400 font-mono">
              Karta Postaci (Atrybuty)
            </h3>
          </div>
          <p className="text-[11px] text-slate-500 font-medium mt-0.5">
            Stały rozwój poziomów zasilany zadaniami i wyzwaniami
          </p>
        </div>

        {/* Mini score badge */}
        <div className="bg-indigo-50 border border-indigo-100 px-3 py-1.5 rounded-full flex items-center gap-1.5 shrink-0">
          <span className="text-xs font-black text-indigo-700 font-mono">
            {overallPercentage}%
          </span>
          <span className="text-[9px] uppercase font-bold text-indigo-500 font-mono tracking-wider">
            Dziś
          </span>
        </div>
      </div>

      {/* Progress Bars Stack */}
      <div className="space-y-5">
        {categoriesConfig.map((cat) => {
          const { levelData, barColor, textColor, badgeColor, bgLight, borderLight, icon: Icon, name, label } = cat;

          return (
            <div key={cat.id} className="space-y-2">
              {/* Category Info */}
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <div className={`p-1.5 rounded-lg ${bgLight} ${textColor} border ${borderLight} shrink-0`}>
                    <Icon className="w-4 h-4" />
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-extrabold text-slate-800">
                      {name}
                    </span>
                    <span className={`text-[10px] font-extrabold px-1.5 py-0.5 rounded-md border ${badgeColor} font-mono`}>
                      Lvl {levelData.currentLevel}
                    </span>
                    <span className="hidden sm:inline-block text-[10px] text-slate-400 ml-1 font-normal">
                      {label}
                    </span>
                  </div>
                </div>

                {/* Progress Details */}
                <div className="flex items-center gap-1.5 shrink-0">
                  <span className="text-[11px] font-mono font-semibold text-slate-400">
                    {levelData.xpInCurrentLevel} / {levelData.xpToNextLevel} XP
                  </span>
                  <span className={`text-xs font-black font-mono ${textColor}`}>
                    {Math.round(levelData.progressPercentage)}%
                  </span>
                </div>
              </div>

              {/* Progress Track */}
              <div className="relative w-full h-3 bg-slate-100 rounded-full overflow-hidden border border-slate-200/40">
                <motion.div
                  initial={{ width: 0 }}
                  animate={{ width: `${levelData.progressPercentage}%` }}
                  transition={{ duration: 1.0, type: "spring", stiffness: 60, damping: 15 }}
                  className={`h-full rounded-full ${barColor} shadow-[inset_-3px_0_4px_rgba(0,0,0,0.15)]`}
                />
              </div>
            </div>
          );
        })}
      </div>

      {/* Footer statistics breakdown */}
      <div className="mt-5 pt-4 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-400">
        <span className="font-medium flex items-center gap-1.5">
          <CheckCircle className="w-3.5 h-3.5 text-indigo-500" />
          Zadania dzisiaj: {completedTasks} / {totalTasks}
        </span>
        <span className="font-mono text-[10px] text-slate-400 font-bold">
          {totalTasks === 0 ? "Brak zaplanowanych nawyków" : "Każdy nawyk zbliża Cię do awansu!"}
        </span>
      </div>
    </div>
  );
}
