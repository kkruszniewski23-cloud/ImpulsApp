import React, { useState, memo } from "react";
import { SmartGoal, GoalStep, UserPreferences } from "../types";
import { 
  Target, 
  Calendar, 
  Plus, 
  CheckSquare, 
  Square, 
  Trash2, 
  Award, 
  Sparkles, 
  HelpCircle, 
  Check, 
  Clock, 
  ShieldCheck, 
  ChevronRight, 
  AlertCircle, 
  Heart,
  Search,
  X
} from "lucide-react";
import { feedback } from "../utils/feedbackUtils";
import Modal from "./Modal";

interface GoalsViewProps {
  user: UserPreferences;
  goals: SmartGoal[];
  onAddGoal: (goal: SmartGoal) => void;
  onToggleStep: (goalId: string, stepId: string) => void;
  onDeleteGoal: (goalId: string) => void;
  onAddStepToGoal: (goalId: string, stepTitle: string) => void;
  onOpenNotifications: (text: string) => void;
  isPremium?: boolean;
  onUpgradeToPremium?: () => void;
}

function GoalsView({
  user, 
  goals, 
  onAddGoal, 
  onToggleStep, 
  onDeleteGoal, 
  onAddStepToGoal, 
  onOpenNotifications,
  // audit H10: was `= true` -- fail-open. Every real call site passes this
  // explicitly, so this only ever mattered as a landmine for a future caller
  // that forgets to; fail-closed is the safe default for a paid feature gate.
  isPremium = false,
  onUpgradeToPremium
}: GoalsViewProps) {
  const [showAddModal, setShowAddModal] = useState(false);
  const [selectedGoalId, setSelectedGoalId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'active' | 'completed'>('active');
  const [searchQuery, setSearchQuery] = useState("");

  const activeGoalsCount = goals.filter(g => (g.progress || 0) < 100).length;
  const canAddGoal = isPremium || activeGoalsCount < 1;

  // Form states for SMART wizard
  const [title, setTitle] = useState(""); // Specific (S)
  const [measurable, setMeasurable] = useState(""); // Measurable (M)
  const [achievable, setAchievable] = useState(""); // Achievable (A)
  const [relevance, setRelevance] = useState(""); // Relevant (R)
  const [category, setCategory] = useState("Produktywność");
  const [targetDate, setTargetDate] = useState(""); // Time-bound (T)
  const [subStepsText, setSubStepsText] = useState(""); // Initial steps

  // Adding single step state inside goal detail
  const [newStepText, setNewStepText] = useState("");

  const categories = ["Produktywność", "Fitness", "Uważność", "Biznes", "Finanse", "Relacje", "Ogólne"];

  // Filter goals by search query first
  const filteredGoals = goals.filter(g => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) return true;
    return (
      g.title.toLowerCase().includes(query) || 
      g.category.toLowerCase().includes(query) ||
      g.measurable.toLowerCase().includes(query)
    );
  });

  const activeGoals = filteredGoals.filter(g => g.progress < 100);
  const completedGoals = filteredGoals.filter(g => g.progress === 100);

  const displayedGoals = activeTab === 'active' ? activeGoals : completedGoals;

  const handleSubmitGoal = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canAddGoal) {
      onOpenNotifications("Osiągnąłeś limit darmowych celów SMART. Przejdź na Premium, by dodać ich więcej");
      if (onUpgradeToPremium) {
        onUpgradeToPremium();
      }
      return;
    }
    if (!title.trim() || !measurable.trim() || !targetDate) {
      alert("Proszę uzupełnić kluczowe pola celu SMART!");
      return;
    }

    // Split sub-steps list by lines or commas
    const parsedSteps: GoalStep[] = subStepsText
      .split(/[\n,]+/)
      .map((s, idx) => ({
        id: `step-${Date.now()}-${idx}`,
        title: s.trim(),
        completed: false
      }))
      .filter(s => s.title.length > 0);

    const newGoal: SmartGoal = {
      id: `goal-${Date.now()}`,
      title: title.trim(),
      measurable: measurable.trim(),
      achievable: achievable.trim() || "Wskazano na bazie zasobów i nawyków",
      relevance: relevance.trim() || "Pomaga w budowaniu długoterminowej doskonałości",
      category,
      targetDate,
      steps: parsedSteps,
      progress: parsedSteps.length > 0 ? 0 : 100,
      createdAt: new Date().toISOString()
    };

    onAddGoal(newGoal);
    feedback.success();
    feedback.playSuccess();
    onOpenNotifications("Dodano nowy cel SMART! Trzymamy mocno kciuki! 🎯");
    
    // Reset form
    setTitle("");
    setMeasurable("");
    setAchievable("");
    setRelevance("");
    setCategory("Produktywność");
    setTargetDate("");
    setSubStepsText("");
    setShowAddModal(false);
  };

  const handleAddNewStep = (goalId: string) => {
    if (newStepText.trim()) {
      onAddStepToGoal(goalId, newStepText.trim());
      setNewStepText("");
      feedback.light();
      feedback.playTap();
      onOpenNotifications("Dodano krok do wykonania!");
    }
  };

  return (
    <div className="flex flex-col flex-1 overflow-y-auto bg-slate-950 text-slate-100 p-6 scrollbar-none pb-24 h-full relative font-sans">
      
      {/* Top Banner & Trigger */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 mb-6 bg-gradient-to-b from-slate-900 to-slate-950 p-4 rounded-2xl border border-slate-900">
        <div className="flex-1 min-w-0">
          <h2 className="text-xl font-bold tracking-tight text-white flex items-center gap-2">
            <Target className="w-5 h-5 text-indigo-400 rotate-45" /> SMART Cele
          </h2>
          <p className="text-xs text-slate-400">Wyznaczaj i rozbijaj aspiracje na mniejsze części i konkretne kroki</p>
        </div>
        <button
          id="btn-open-add-goal-modal"
          onClick={() => {
            feedback.selection();
            feedback.playTap();
            if (canAddGoal) {
              setShowAddModal(true);
            } else {
              onOpenNotifications("Osiągnąłeś limit darmowych celów SMART. Przejdź na Premium, by dodać ich więcej");
              if (onUpgradeToPremium) {
                onUpgradeToPremium();
              }
            }
          }}
          className="flex items-center gap-1.5 px-4 py-2 rounded-full bg-white text-slate-950 font-bold text-xs hover:bg-indigo-50 transition-all cursor-pointer shrink-0 whitespace-nowrap"
        >
          <Plus className="w-4 h-4 text-slate-950" /> Nowy cel
        </button>
      </div>

      {/* SMART Educational helper banner */}
      <div className="p-4 rounded-xl bg-slate-900/60 border border-slate-800/80 mb-6 flex gap-3 items-start">
        <div className="w-8 h-8 rounded-full bg-indigo-500/10 flex items-center justify-center text-indigo-400 shrink-0">
          <HelpCircle className="w-4.5 h-4.5" />
        </div>
        <div className="text-xs leading-relaxed">
          <span className="font-bold text-white block mb-0.5">Czym jest cel SMART?</span>
          Metodologia SMART pomaga przekształcić ogólne marzenia w precyzyjne cele: 
          <span className="font-semibold text-indigo-300"> S</span>pecyficzny, 
          <span className="font-semibold text-indigo-300"> M</span>ierzalny, 
          <span className="font-semibold text-indigo-300"> A</span>mbitny/Osiągalny, 
          <span className="font-semibold text-indigo-300"> R</span>ealny oraz 
          <span className="font-semibold text-indigo-300"> T</span>erminowy.
        </div>
      </div>

      {/* Search Bar */}
      <div className="mb-6 relative">
        <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none">
          <Search className="h-4 w-4 text-slate-500" />
        </div>
        <input
          id="goals-search-input"
          type="text"
          placeholder="Szukaj celu po nazwie, kategorii lub mierniku..."
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          className="w-full bg-slate-900/40 border border-slate-800/80 hover:border-slate-800 focus:border-indigo-500 rounded-2xl pl-11 pr-10 py-3 text-xs text-white placeholder-slate-500 focus:outline-none transition-all"
        />
        {searchQuery && (
          <button
            type="button"
            onClick={() => {
              feedback.selection();
              feedback.playTap();
              setSearchQuery("");
            }}
            className="absolute inset-y-0 right-0 pr-4 flex items-center text-slate-500 hover:text-slate-300 transition-colors cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      {/* Segmented Tab Switcher */}
      <div className="p-1 bg-slate-900/60 rounded-2xl border border-slate-800/80 flex gap-2 mb-6">
        <button
          type="button"
          onClick={() => {
            feedback.selection();
            feedback.playTap();
            setActiveTab('active');
          }}
          className={`flex-1 py-2.5 px-3 rounded-xl text-xs font-bold transition-all cursor-pointer text-center flex items-center justify-center gap-1.5 ${
            activeTab === 'active'
              ? "bg-indigo-600 text-white shadow-lg shadow-indigo-600/10"
              : "text-slate-400 hover:text-slate-200"
          }`}
        >
          <Clock className="w-3.5 h-3.5" />
          <span>W trakcie ({activeGoals.length})</span>
        </button>
        <button
          type="button"
          onClick={() => {
            feedback.selection();
            feedback.playTap();
            setActiveTab('completed');
          }}
          className={`flex-1 py-2.5 px-3 rounded-xl text-xs font-bold transition-all cursor-pointer text-center flex items-center justify-center gap-1.5 ${
            activeTab === 'completed'
              ? "bg-indigo-600 text-white shadow-lg shadow-indigo-600/10"
              : "text-slate-400 hover:text-slate-200"
          }`}
        >
          <Award className="w-3.5 h-3.5" />
          <span>Zrealizowane ({completedGoals.length})</span>
        </button>
      </div>

      {/* Grid of Goals */}
      <div className="space-y-4 flex-1">
        {displayedGoals.map((goal) => (
          // audit H5: kept as a div (not a <button>) because it contains a
          // real nested delete <button> below -- a button can't legally
          // contain another button. role/tabIndex/onKeyDown give it the
          // same keyboard affordance instead.
          <div
            key={goal.id}
            id={`goal-card-${goal.id}`}
            role="button"
            tabIndex={0}
            onClick={() => {
              feedback.light();
              feedback.playTap();
              setSelectedGoalId(goal.id === selectedGoalId ? null : goal.id);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                feedback.light();
                feedback.playTap();
                setSelectedGoalId(goal.id === selectedGoalId ? null : goal.id);
              }
            }}
            className={`p-5 rounded-3xl border transition-all cursor-pointer flex flex-col justify-between ${
              selectedGoalId === goal.id
                ? "bg-slate-900 border-indigo-500 shadow-lg shadow-indigo-500/5"
                : "bg-slate-900/40 border-slate-800 hover:border-slate-800/80 hover:bg-slate-900/20"
            }`}
          >
            {/* Header / Meta */}
            <div className="flex justify-between items-start mb-3">
              <div>
                <span className="px-2.5 py-0.5 rounded-full text-[10px] bg-indigo-50/10 border border-indigo-500/20 text-indigo-400 font-bold uppercase tracking-wider">
                  {goal.category}
                </span>
                <span className="text-[10px] text-slate-500 font-mono ml-2">
                  Do: {goal.targetDate}
                </span>
              </div>
              <button
                id={`delete-goal-${goal.id}`}
                onClick={(e) => {
                  e.stopPropagation();
                  feedback.warning();
                  feedback.playWarning();
                  onDeleteGoal(goal.id);
                  onOpenNotifications("Usuwanie celu ukończone.");
                }}
                className="p-1 hover:text-red-500 text-slate-500 rounded transition-colors cursor-pointer"
                title="Usuń cel"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>

            {/* Goal Title */}
            <h3 id={`goal-title-${goal.id}`} className="text-base font-bold text-white mb-2 leading-snug">
              {goal.title}
            </h3>

            {/* Progress indicators */}
            <div className="space-y-1.5 mt-2">
              <div className="flex justify-between text-[11px] font-bold text-slate-400">
                <span>Postęp realizacji</span>
                <span className="text-white">{Math.round(goal.progress)}%</span>
              </div>
              <div className="h-1.5 w-full bg-slate-950 rounded-full overflow-hidden">
                <div 
                  className="h-full bg-gradient-to-r from-indigo-500 to-indigo-600 transition-all"
                  style={{ width: `${goal.progress}%` }}
                />
              </div>
              <div className="text-[10px] text-slate-500 flex justify-between pt-0.5 font-mono">
                <span>Milestones: {goal.steps.filter(s => s.completed).length} / {goal.steps.length}</span>
                <span>{selectedGoalId === goal.id ? "Kliknij, aby zwinąć szczegóły" : "Kliknij, aby rozwinąć plan działania"}</span>
              </div>
            </div>

            {/* Expanded Steps breakdown */}
            {selectedGoalId === goal.id && (
              // audit H5: onClick here only stops propagation to the card's
              // own toggle handler above -- it doesn't perform any action
              // itself, so there's nothing for a keyboard user to "activate"
              // and no keyboard equivalent to add.
              // eslint-disable-next-line jsx-a11y/no-static-element-interactions, jsx-a11y/click-events-have-key-events
              <div className="mt-5 pt-4 border-t border-slate-800/80 space-y-4" onClick={(e) => e.stopPropagation()}>
                
                {/* SMART properties checkcard */}
                <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-900 text-[11px] text-slate-400 space-y-1.5">
                  <div>
                    <span className="font-bold text-indigo-400 uppercase tracking-widest text-[9px] block">Mierzalność [M]:</span>
                    <span className="text-slate-300">{goal.measurable}</span>
                  </div>
                  {goal.achievable && (
                    <div>
                      <span className="font-bold text-indigo-400 uppercase tracking-widest text-[9px] block">Wykonalność [A]:</span>
                      <span className="text-slate-300">{goal.achievable}</span>
                    </div>
                  )}
                  {goal.relevance && (
                    <div>
                      <span className="font-bold text-indigo-400 uppercase tracking-widest text-[9px] block">Znaczenie dla celów [R]:</span>
                      <span className="text-slate-300">{goal.relevance}</span>
                    </div>
                  )}
                </div>

                {/* Sub Steps Header */}
                <div className="text-xs font-bold text-indigo-300 uppercase tracking-wider flex items-center gap-1">
                  🔍 Kroki akcji (Milestones)
                </div>

                {/* Sub Steps List */}
                <div className="space-y-2">
                  {goal.steps.map((step) => (
                    <button
                      type="button"
                      key={step.id}
                      id={`goal-step-${step.id}`}
                      onClick={() => onToggleStep(goal.id, step.id)}
                      className="w-full flex gap-2.5 items-center p-3 rounded-xl bg-slate-950/40 hover:bg-slate-950/80 hover:text-white border border-slate-900 transition-all cursor-pointer text-left"
                    >
                      {step.completed ? (
                        <CheckSquare className="w-4 h-4 text-emerald-400 fill-emerald-500/10 shrink-0" />
                      ) : (
                        <Square className="w-4 h-4 text-slate-600 shrink-0" />
                      )}
                      <span className={`text-xs ${step.completed ? "line-through text-slate-500" : "text-slate-200"}`}>
                        {step.title}
                      </span>
                    </button>
                  ))}
                  {goal.steps.length === 0 && (
                    <p className="text-[11px] italic text-slate-500 text-center py-2">Brak kroków. Dodaj kroki do planu działania poniżej.</p>
                  )}
                </div>

                {/* Add new sub step input */}
                <div className="flex gap-2 justify-between">
                  <input
                    id={`add-step-input-${goal.id}`}
                    type="text"
                    required
                    placeholder="Wpisz kolejny krok..."
                    value={newStepText}
                    onChange={(e) => setNewStepText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        handleAddNewStep(goal.id);
                      }
                    }}
                    className="flex-1 text-xs bg-slate-950 rounded-xl px-3.5 border border-slate-800 text-white focus:outline-none focus:border-indigo-500"
                  />
                  <button
                    id={`add-step-btn-${goal.id}`}
                    type="button"
                    onClick={() => handleAddNewStep(goal.id)}
                    className="p-2.5 bg-indigo-600 hover:bg-indigo-500 rounded-xl text-white font-bold text-xs cursor-pointer"
                  >
                    Dodaj
                  </button>
                </div>
              </div>
            )}
          </div>
        ))}

        {/* Empty States */}
        {activeTab === 'active' && activeGoals.length === 0 && (
          <div className="text-center py-16 border border-dashed border-slate-800 rounded-3xl bg-slate-900/10 px-6">
            <Target className="w-12 h-12 text-slate-600 mx-auto mb-4 animate-bounce" />
            <h4 className="text-base font-bold text-white mb-2">
              {searchQuery ? "Brak wyników wyszukiwania" : "Brak aktywnych celów SMART"}
            </h4>
            <p className="text-xs text-slate-400 max-w-xs leading-relaxed mx-auto mb-6">
              {searchQuery 
                ? "Spróbuj zmienić słowa kluczowe lub wyczyścić filtr wyszukiwania."
                : "Udowodniono naukowo, że zdefiniowanie celów metodą SMART zwiększa prawdopodobieństwo sukcesu aż o 75%! Dodaj swój pierwszy cel już teraz."
              }
            </p>
            {!searchQuery && (
              <button
                onClick={() => {
                  feedback.selection();
                  feedback.playTap();
                  setShowAddModal(true);
                }}
                className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-full bg-indigo-600 text-white font-bold text-xs hover:bg-indigo-500 transition-all cursor-pointer whitespace-nowrap shadow-lg shadow-indigo-600/10"
              >
                <Plus className="w-4 h-4" /> Dodaj pierwszy cel
              </button>
            )}
          </div>
        )}

        {activeTab === 'completed' && completedGoals.length === 0 && (
          <div className="text-center py-16 border border-dashed border-slate-800 rounded-3xl bg-slate-900/10 px-6">
            <Award className="w-12 h-12 text-slate-600 mx-auto mb-4 animate-pulse" />
            <h4 className="text-base font-bold text-white mb-2">
              {searchQuery ? "Brak wyników wyszukiwania" : "Brak ukończonych celów"}
            </h4>
            <p className="text-xs text-slate-400 max-w-xs leading-relaxed mx-auto">
              {searchQuery 
                ? "Spróbuj zmienić słowa kluczowe lub wyczyścić filtr wyszukiwania."
                : "Wykonuj kolejne kroki, aby zobaczyć tu swoje sukcesy! Trzymamy kciuki za Twoje postępy. 🐾✨"
              }
            </p>
          </div>
        )}
      </div>

      {/* SMART Goal Creation Dialog Modal */}
      {showAddModal && (
        <Modal
          id="add-goal-modal"
          onClose={() => setShowAddModal(false)}
          ariaLabel="Dodaj cel SMART"
          className="fixed inset-0 z-40 bg-black/85 backdrop-blur-xs flex items-center justify-center p-5 overflow-y-auto"
        >
          <div className="w-full max-w-md rounded-3xl bg-slate-900 border border-slate-800 p-6 shadow-2xl relative my-8">
            <h3 className="text-lg font-bold text-white mb-4 flex items-center gap-2">
              <Sparkles className="w-5 h-5 text-indigo-400" /> Dodaj cel SMART
            </h3>

            <form onSubmit={handleSubmitGoal} className="space-y-4">
              {/* S: Title */}
              <div>
                <label htmlFor="form-goal-title" className="block text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-2">
                  S - Cel Specyficzny (Tytuł celu) *
                </label>
                <input
                  id="form-goal-title"
                  type="text"
                  required
                  placeholder="np. Osiągnąć płynność w prowadzeniu spotkań biznesowych"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-xs text-white focus:outline-none focus:border-indigo-500 placeholder-slate-600"
                />
              </div>

              {/* M: Measurable */}
              <div>
                <label htmlFor="form-goal-measurable" className="block text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-2">
                  M - Jak zmierzysz postęp? (Mierzalność) *
                </label>
                <input
                  id="form-goal-measurable"
                  type="text"
                  required
                  placeholder="np. Przeprowadzić 5 prezentacji i zebrać pozytywny feedback"
                  value={measurable}
                  onChange={(e) => setMeasurable(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-xs text-white focus:outline-none focus:border-indigo-500 placeholder-slate-600"
                />
              </div>

              {/* Category picker & T */}
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label htmlFor="form-goal-category" className="block text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-2">
                    Kategoria
                  </label>
                  <select
                    id="form-goal-category"
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-indigo-500 cursor-pointer"
                  >
                    {categories.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="form-goal-date" className="block text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-2">
                    T - Termin realizacji *
                  </label>
                  <input
                    id="form-goal-date"
                    type="date"
                    required
                    value={targetDate}
                    onChange={(e) => setTargetDate(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-indigo-500 cursor-pointer"
                  />
                </div>
              </div>

              {/* A: Achievable (Optional details) */}
              <div>
                <label htmlFor="form-goal-achievable" className="block text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-2">
                  A - Jakie kroki sprawią, że cel jest osiągalny?
                </label>
                <input
                  id="form-goal-achievable"
                  type="text"
                  placeholder="np. Mam mentora w firmie oraz darmowy kurs wideo"
                  value={achievable}
                  onChange={(e) => setAchievable(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-xs text-white focus:outline-none focus:border-indigo-500 placeholder-slate-600"
                />
              </div>

              {/* R: Relevant (Optional details) */}
              <div>
                <label htmlFor="form-goal-relevance" className="block text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-2">
                  R - Dlaczego ten cel jest dla Ciebie istotny?
                </label>
                <input
                  id="form-goal-relevance"
                  type="text"
                  placeholder="np. Pozytywna ocena roczna i możliwość podwyżki we wrześniu"
                  value={relevance}
                  onChange={(e) => setRelevance(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-xs text-white focus:outline-none focus:border-indigo-500 placeholder-slate-600"
                />
              </div>

              {/* Actionable items list init */}
              <div>
                <label htmlFor="form-goal-steps" className="block text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-2">
                  Początkowe kroki (Rozbij zadanie, osobne linie)
                </label>
                <textarea
                  id="form-goal-steps"
                  rows={3}
                  placeholder="Zrób plan spotkania&#10;Wypróbuj prezentację przed lustrem&#10;Poproś o feedback kolegę"
                  value={subStepsText}
                  onChange={(e) => setSubStepsText(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2 text-xs text-white focus:outline-none focus:border-indigo-500 placeholder-slate-600 resize-none font-sans"
                />
              </div>

              {/* Action Buttons */}
              <div className="flex gap-3 pt-3">
                <button
                  id="form-cancel-goal"
                  type="button"
                  onClick={() => {
                    feedback.selection();
                    feedback.playTap();
                    setShowAddModal(false);
                  }}
                  className="flex-1 py-3 bg-slate-800 hover:bg-slate-700 rounded-full font-bold text-xs uppercase tracking-wider text-center cursor-pointer transition-colors text-white"
                >
                  Anuluj
                </button>
                <button
                  id="form-submit-goal"
                  type="submit"
                  className="flex-1 py-3 bg-white text-slate-950 hover:bg-indigo-50 rounded-full font-bold text-xs uppercase tracking-wider text-center cursor-pointer transition-colors"
                >
                  Zapisz cel
                </button>
              </div>
            </form>
          </div>
        </Modal>
      )}

      {/* Footer watermark */}
      <div className="w-full text-center py-8 text-[11px] text-slate-500 font-mono tracking-wide mt-4 border-t border-slate-900/50 flex items-center justify-center gap-1.5 select-none animate-fadeIn">
        <span>Made with</span>
        <Heart className="w-3.5 h-3.5 text-rose-500 animate-pulse fill-rose-500" />
        <span>in Poland</span>
      </div>
    </div>
  );
}

export default memo(GoalsView);
