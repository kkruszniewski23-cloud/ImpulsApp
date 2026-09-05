import React, { useState, useEffect } from "react";

// audit H11: this was a byte-for-byte identical copy in both DuelsScreen.tsx
// and CreateDuelModal.tsx -- shared here so the two can't quietly drift
// apart the way DuelsScreen's now-removed awardXpToUser duplicate did.
interface DuelAvatarProps {
  src?: string;
  name: string;
  borderColorClass?: string;
  className?: string;
}

export default function DuelAvatar({ src, name, borderColorClass = "border-indigo-500", className = "w-12 h-12" }: DuelAvatarProps) {
  const [hasError, setHasError] = useState(false);

  // Fallback to name's first character or "U"
  const displayName = name ? name.trim() : "U";
  const firstLetter = displayName.charAt(0).toUpperCase();

  useEffect(() => {
    setHasError(false);
  }, [src]);

  const isSmall = className.includes("w-7") || className.includes("w-6");
  const textSize = isSmall ? "text-[10px]" : "text-sm";

  if (!src || hasError) {
    return (
      <div
        className={`${className} rounded-full bg-indigo-600/20 border-2 ${borderColorClass} flex items-center justify-center text-white font-extrabold shadow-sm shrink-0 uppercase select-none ${textSize}`}
        title={displayName}
      >
        <span>{firstLetter}</span>
      </div>
    );
  }

  return (
    <div className={`${className} rounded-full border-2 ${borderColorClass} overflow-hidden shadow-sm shrink-0 bg-slate-800 flex items-center justify-center`}>
      <img
        src={src}
        alt={displayName}
        className="w-full h-full object-cover"
        referrerPolicy="no-referrer"
        loading="lazy"
        onError={() => setHasError(true)}
      />
    </div>
  );
}
