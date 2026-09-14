import React, { useState } from "react";
import { Sparkles, Pencil } from "lucide-react";
import { Habit } from "../types";
import { feedback } from "../utils/feedbackUtils";
import Modal from "./Modal";

interface HabitFormModalProps {
  // Present when editing an existing habit; absent when creating a new one.
  habit?: Habit;
  onClose: () => void;
  onSubmit: (title: string, targetValue: number, unit: string) => Promise<void>;
}

/**
 * Custom-habits feature: shared create/edit form. Mirrors GoalsView.tsx's
 * own "Dodaj cel SMART" modal structure/styling -- a plain controlled form
 * inside the shared Modal wrapper, submit calls the passed-in handler and
 * only closes on success (letting the caller's own error toast + the form
 * staying open communicate a failure, e.g. the free/premium habit-slot
 * limit) rather than closing regardless of outcome.
 */
export default function HabitFormModal({ habit, onClose, onSubmit }: HabitFormModalProps) {
  const isEditing = !!habit;
  const [title, setTitle] = useState(habit?.title ?? "");
  const [targetValue, setTargetValue] = useState(habit ? String(habit.targetValue) : "");
  const [unit, setUnit] = useState(habit?.unit ?? "");
  const [isSubmitting, setIsSubmitting] = useState(false);

  const parsedTarget = Number(targetValue);
  const isValid = title.trim().length > 0 && unit.trim().length > 0 && Number.isFinite(parsedTarget) && parsedTarget > 0;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isValid || isSubmitting) return;
    setIsSubmitting(true);
    try {
      await onSubmit(title.trim(), parsedTarget, unit.trim());
      feedback.success();
      feedback.playSuccess();
      onClose();
    } catch {
      // The caller (App.tsx's handleAddHabit/handleEditHabit) already
      // shows a toast explaining what went wrong (e.g. the plan limit) --
      // this just keeps the modal open with the user's input intact so
      // they can adjust and retry instead of losing what they typed.
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Modal
      id="habit-form-modal"
      onClose={onClose}
      ariaLabel={isEditing ? "Edytuj nawyk" : "Dodaj nawyk"}
      className="fixed inset-0 z-40 bg-black/85 backdrop-blur-xs flex items-center justify-center p-5 overflow-y-auto"
    >
      <div className="w-full max-w-md rounded-3xl bg-slate-900 border border-slate-800 p-6 shadow-2xl relative my-8">
        <h3 className="text-lg font-bold text-white mb-4 flex items-center gap-2">
          {isEditing ? <Pencil className="w-5 h-5 text-indigo-400" /> : <Sparkles className="w-5 h-5 text-indigo-400" />}
          {isEditing ? "Edytuj nawyk" : "Dodaj nawyk"}
        </h3>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="form-habit-title" className="block text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-2">
              Nazwa nawyku *
            </label>
            <input
              id="form-habit-title"
              type="text"
              required
              maxLength={200}
              placeholder="np. Poranna medytacja"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-xs text-white focus:outline-none focus:border-indigo-500 placeholder-slate-600"
            />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label htmlFor="form-habit-target" className="block text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-2">
                Cel dzienny *
              </label>
              <input
                id="form-habit-target"
                type="number"
                required
                min={1}
                step="any"
                placeholder="np. 15"
                value={targetValue}
                onChange={(e) => setTargetValue(e.target.value)}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-xs text-white focus:outline-none focus:border-indigo-500 placeholder-slate-600"
              />
            </div>
            <div>
              <label htmlFor="form-habit-unit" className="block text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-2">
                Jednostka *
              </label>
              <input
                id="form-habit-unit"
                type="text"
                required
                maxLength={50}
                placeholder="np. minut, ml, stron"
                value={unit}
                onChange={(e) => setUnit(e.target.value)}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-xs text-white focus:outline-none focus:border-indigo-500 placeholder-slate-600"
              />
            </div>
          </div>

          <div className="flex gap-3 pt-3">
            <button
              id="form-cancel-habit"
              type="button"
              onClick={() => {
                feedback.selection();
                feedback.playTap();
                onClose();
              }}
              className="flex-1 py-3 bg-slate-800 hover:bg-slate-700 rounded-full font-bold text-xs uppercase tracking-wider text-center cursor-pointer transition-colors text-white"
            >
              Anuluj
            </button>
            <button
              id="form-submit-habit"
              type="submit"
              disabled={!isValid || isSubmitting}
              className="flex-1 py-3 bg-white text-slate-950 hover:bg-indigo-50 rounded-full font-bold text-xs uppercase tracking-wider text-center cursor-pointer transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isSubmitting ? "Zapisywanie..." : isEditing ? "Zapisz zmiany" : "Dodaj nawyk"}
            </button>
          </div>
        </form>
      </div>
    </Modal>
  );
}
