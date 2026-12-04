import type { ReactElement, SVGProps } from "react";

import type { Skill } from "../api/types";

type IconProps = SVGProps<SVGSVGElement> & { size?: number };

function Svg({ size = 20, children, ...props }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...props}
    >
      {children}
    </svg>
  );
}

/** OqyAI mark: an open book whose pages form an eye — "оқы", read closely. */
export function LogoMark({ size = 36 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true" focusable="false">
      <rect width="48" height="48" rx="14" fill="#0b675c" />
      <path d="M9 15.5c5.5-2.6 10.5-2.4 15 1.3 4.5-3.7 9.5-3.9 15-1.3v19c-5.5-2.6-10.5-2.4-15 1.3-4.5-3.7-9.5-3.9-15-1.3z" fill="#f6f3ec" />
      <path d="M24 16.8v19" stroke="#0b675c" strokeWidth="2" />
      <circle cx="24" cy="26" r="4.2" fill="#f8bd2a" />
      <circle cx="24" cy="26" r="1.6" fill="#13302d" />
    </svg>
  );
}

export const Icons = {
  check: (p: IconProps) => (
    <Svg {...p}>
      <path d="M5 12.5l4.5 4.5L19 7.5" />
    </Svg>
  ),
  cross: (p: IconProps) => (
    <Svg {...p}>
      <path d="M6 6l12 12M18 6L6 18" />
    </Svg>
  ),
  bulb: (p: IconProps) => (
    <Svg {...p}>
      <path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.6 10.8c.7.5 1.1 1.3 1.1 2.2h5c0-.9.4-1.7 1.1-2.2A6 6 0 0 0 12 3z" />
    </Svg>
  ),
  arrowRight: (p: IconProps) => (
    <Svg {...p}>
      <path d="M5 12h14M13 6l6 6-6 6" />
    </Svg>
  ),
  arrowUp: (p: IconProps) => (
    <Svg {...p}>
      <path d="M12 19V5M6 11l6-6 6 6" />
    </Svg>
  ),
  arrowDown: (p: IconProps) => (
    <Svg {...p}>
      <path d="M12 5v14M6 13l6 6 6-6" />
    </Svg>
  ),
  offline: (p: IconProps) => (
    <Svg {...p}>
      <path d="M4 17.5a3.5 3.5 0 0 1 1.3-6.8 6 6 0 0 1 11.4-1.2A4.5 4.5 0 0 1 18 17.5H8" />
      <path d="M9 14.5l2 2 4-4" />
    </Svg>
  ),
  cloudUp: (p: IconProps) => (
    <Svg {...p}>
      <path d="M7 18a4 4 0 0 1-.6-7.96A6 6 0 0 1 18 9a4.5 4.5 0 0 1 0 9" />
      <path d="M12 21v-8M9 16l3-3 3 3" />
    </Svg>
  ),
  wifiOff: (p: IconProps) => (
    <Svg {...p}>
      <path d="M2 8.5a15 15 0 0 1 4.5-2.8M10 5.1A15 15 0 0 1 22 8.5M5 12a10 10 0 0 1 3.5-2M15 10.3A10 10 0 0 1 19 12M8.5 15.5a5 5 0 0 1 7 0M12 19h.01M3 3l18 18" />
    </Svg>
  ),
  alert: (p: IconProps) => (
    <Svg {...p}>
      <path d="M12 9v4M12 17h.01M10.3 3.9L2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" />
    </Svg>
  ),
  route: (p: IconProps) => (
    <Svg {...p}>
      <circle cx="6" cy="19" r="2.5" />
      <circle cx="18" cy="5" r="2.5" />
      <path d="M8.5 19H16a3 3 0 0 0 0-6H8a3 3 0 0 1 0-6h7.5" />
    </Svg>
  ),
  chart: (p: IconProps) => (
    <Svg {...p}>
      <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />
    </Svg>
  ),
  flag: (p: IconProps) => (
    <Svg {...p}>
      <path d="M5 21V4M5 4h11l-2 4 2 4H5" />
    </Svg>
  ),
  compass: (p: IconProps) => (
    <Svg {...p}>
      <circle cx="12" cy="12" r="9" />
      <path d="M15.5 8.5l-2 5-5 2 2-5z" />
    </Svg>
  ),
  sparkle: (p: IconProps) => (
    <Svg {...p}>
      <path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 16l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7z" />
    </Svg>
  ),
  book: (p: IconProps) => (
    <Svg {...p}>
      <path d="M4 5.5c3-1.5 5.7-1.3 8 .8 2.3-2.1 5-2.3 8-.8V19c-3-1.5-5.7-1.3-8 .8-2.3-2.1-5-2.3-8-.8z" />
      <path d="M12 6.3v13.5" />
    </Svg>
  ),
};

/** Each reading skill has a stable colour and icon across the app. */
export const skillStyle: Record<Skill, { tint: string; ink: string; ring: string; bar: string; icon: (p: IconProps) => ReactElement }> = {
  locate_information: {
    tint: "bg-sky-100",
    ink: "text-sky-800",
    ring: "ring-sky-300",
    bar: "bg-sky-500",
    icon: (p) => (
      <Svg {...p}>
        <circle cx="10.5" cy="10.5" r="6" />
        <path d="M15 15l5 5M8 10.5h5" />
      </Svg>
    ),
  },
  main_idea: {
    tint: "bg-violet-100",
    ink: "text-violet-800",
    ring: "ring-violet-300",
    bar: "bg-violet-500",
    icon: (p) => (
      <Svg {...p}>
        <circle cx="12" cy="12" r="8.5" />
        <circle cx="12" cy="12" r="4.5" />
        <circle cx="12" cy="12" r="0.8" fill="currentColor" />
      </Svg>
    ),
  },
  inference: {
    tint: "bg-amber-100",
    ink: "text-amber-900",
    ring: "ring-amber-300",
    bar: "bg-amber-500",
    icon: (p) => (
      <Svg {...p}>
        <path d="M9 4h6v3.5a1.8 1.8 0 1 0 0 3.5V15h-3.5a1.8 1.8 0 1 1-3.5 0H4V9.5h3.5a1.8 1.8 0 1 0 0-3.5H4" />
        <path d="M15 11h5v9H9v-5" />
      </Svg>
    ),
  },
};

export function SkillIcon({ skill, size = 20, className = "" }: { skill: Skill; size?: number; className?: string }) {
  const Icon = skillStyle[skill].icon;
  return <Icon size={size} className={className} />;
}
