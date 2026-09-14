import React from "react";

interface ImpulsLogoProps {
  notificationCount?: number;
  sizeClassName?: string;
  boltSizeClassName?: string;
  roundedClassName?: string;
}

export default function ImpulsLogo({
  notificationCount = 1,
  sizeClassName = "w-14 h-14",
  boltSizeClassName = "w-8 h-9",
  roundedClassName = "rounded-2xl",
}: ImpulsLogoProps) {
  return (
    <div id="impuls-logo-root" className="relative inline-flex select-none">
      {/* Main Container: Beautiful cream/beige background, golden border, soft shadow, smooth squircle corners */}
      <div
        id="impuls-logo-container"
        className={`${sizeClassName} bg-[#FAF3E8] border-[1.5px] border-[#C5A377] ${roundedClassName} flex items-center justify-center shadow-sm`}
      >
        {/* Perfectly Proportioned 1:1 Sharp Lightning Bolt SVG */}
        <svg
          id="impuls-logo-svg"
          viewBox="0 0 100 100"
          className={`${boltSizeClassName} text-[#3B2314]`}
          fill="currentColor"
        >
          <polygon
            points="55,12 37,52 49,52 45,88 63,44 50,44"
            fill="#3B2314"
            stroke="#3B2314"
            strokeWidth="0.5"
            strokeLinejoin="round"
          />
        </svg>
      </div>

      {/* Vibrant Red Terracotta Notification Badge with a white stroke to pop */}
      {notificationCount > 0 && (
        <div
          id="impuls-logo-badge"
          className="absolute -top-1 -right-1 w-[22px] h-[22px] bg-[#C0503A] text-white text-[11px] font-sans font-bold rounded-full flex items-center justify-center shadow-[0_2px_5px_rgba(0,0,0,0.18)] border-[1.5px] border-white"
        >
          {notificationCount}
        </div>
      )}
    </div>
  );
}

export { ImpulsLogo };
