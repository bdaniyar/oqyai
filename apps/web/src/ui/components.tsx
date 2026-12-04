import { useEffect, useRef, type ButtonHTMLAttributes, type ReactNode } from "react";

import type { Passage, Skill } from "../api/types";
import { useT } from "../i18n/context";
import { Icons, SkillIcon, skillStyle } from "./icons";
import type { Journey, Stage } from "./journey";

export function Button({
  variant = "primary",
  className = "",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "secondary" | "ghost" }) {
  const styles = {
    primary: "btn-ledge bg-oq-600 text-white hover:bg-oq-700 disabled:bg-stone-300 disabled:text-stone-500 disabled:shadow-none",
    secondary:
      "border-2 border-stone-300 bg-white text-ink hover:border-oq-500 hover:bg-oq-50 active:bg-oq-100 disabled:text-stone-400 disabled:hover:border-stone-300 disabled:hover:bg-white",
    ghost: "text-oq-800 hover:bg-oq-100/70 active:bg-oq-100 disabled:text-stone-400",
  }[variant];
  return (
    <button
      type="button"
      className={`inline-flex min-h-12 items-center justify-center gap-2 rounded-2xl px-5 text-base font-bold tracking-tight transition-colors focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-oq-500 disabled:cursor-not-allowed ${styles} ${className}`}
      {...props}
    />
  );
}

/** Screen wrapper: moves focus to the heading on screen change (keyboard, screen readers). */
export function Screen({
  title,
  eyebrow,
  lead,
  children,
}: {
  title: string;
  eyebrow?: ReactNode;
  lead?: ReactNode;
  children: ReactNode;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    window.scrollTo({ top: 0 });
  }, [title]);
  return (
    <section className="flex flex-col gap-5">
      <header className="flex flex-col gap-2">
        {eyebrow && <div className="text-sm font-semibold text-oq-700">{eyebrow}</div>}
        <h1
          ref={heading}
          tabIndex={-1}
          className="text-[1.65rem] leading-[1.15] font-extrabold tracking-tight text-ink outline-none sm:text-4xl"
        >
          {title}
        </h1>
        {lead && <p className="max-w-prose text-[17px] leading-relaxed text-stone-700">{lead}</p>}
      </header>
      {children}
    </section>
  );
}

export function Card({ children, className = "", as: Tag = "div" }: { children: ReactNode; className?: string; as?: "div" | "section" | "article" | "li" }) {
  return <Tag className={`rounded-3xl border border-stone-200/80 bg-white p-4 shadow-lift sm:p-5 ${className}`}>{children}</Tag>;
}

export function Notice({
  tone = "info",
  icon,
  children,
}: {
  tone?: "info" | "success" | "warning" | "error";
  icon?: ReactNode;
  children: ReactNode;
}) {
  const styles = {
    info: "border-sky-200 bg-sky-50 text-sky-950",
    success: "border-oq-200 bg-oq-50 text-oq-900",
    warning: "border-amber-200 bg-amber-50 text-amber-950",
    error: "border-rose-200 bg-rose-50 text-rose-950",
  }[tone];
  return (
    <div className={`flex gap-3 rounded-2xl border px-4 py-3 text-[15px] leading-relaxed ${styles}`}>
      {icon && <span className="mt-0.5 shrink-0">{icon}</span>}
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** Passage on "paper", with the evidence quote marked when given. */
export function PassageView({ passage, highlight, compact = false }: { passage: Passage; highlight?: string; compact?: boolean }) {
  const t = useT();
  const index = highlight ? passage.text.indexOf(highlight) : -1;
  return (
    <article aria-label={t.task.text} className="rounded-3xl border border-stone-200 bg-[#fffdf8] p-4 shadow-lift sm:p-6">
      <p className="mb-1 flex items-center gap-1.5 text-xs font-bold tracking-wider text-stone-500 uppercase">
        <Icons.book size={14} /> {t.task.text}
      </p>
      <h2 className="text-lg font-extrabold text-ink sm:text-xl">{passage.title}</h2>
      <p className={`mt-2 leading-[1.7] whitespace-pre-line text-stone-800 ${compact ? "text-base" : "text-[17px]"}`}>
        {index >= 0 && highlight ? (
          <>
            {passage.text.slice(0, index)}
            <mark className="quote-mark text-ink" data-testid="evidence-mark">
              {highlight}
            </mark>
            {passage.text.slice(index + highlight.length)}
          </>
        ) : (
          passage.text
        )}
      </p>
    </article>
  );
}

export function SkillBadge({ skill, size = "md" }: { skill: Skill; size?: "sm" | "md" }) {
  const t = useT();
  const style = skillStyle[skill];
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full font-bold ${style.tint} ${style.ink} ${
        size === "sm" ? "px-2.5 py-0.5 text-xs" : "px-3 py-1 text-sm"
      }`}
    >
      <SkillIcon skill={skill} size={size === "sm" ? 14 : 16} />
      {t.skills[skill]}
    </span>
  );
}

/** Three-step level meter (1–3), with an accessible label. */
export function LevelMeter({ level, skill, label }: { level: number; skill?: Skill; label?: string }) {
  const t = useT();
  const bar = skill ? skillStyle[skill].bar : "bg-oq-600";
  return (
    <span className="inline-flex items-end gap-0.5" role="img" aria-label={label ?? t.task.levelOf(level)}>
      {[1, 2, 3].map((step) => (
        <span key={step} className={`w-1.5 rounded-sm ${step <= level ? bar : "bg-stone-300"}`} style={{ height: 6 + step * 4 }} />
      ))}
    </span>
  );
}

export function ProgressBar({ value, max, className = "", label, tone = "bg-oq-500" }: { value: number; max: number; className?: string; label: string; tone?: string }) {
  const percent = max > 0 ? Math.round((value / max) * 100) : 0;
  return (
    <div
      className={`h-3 overflow-hidden rounded-full bg-stone-200 ${className}`}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={value}
    >
      <div className={`h-full rounded-full ${tone} transition-[width] duration-500`} style={{ width: `${percent}%` }} />
    </div>
  );
}

/** Diagnosis → practice → reflection, with truthful counts. */
export function RouteStepper({ journey, compact = false }: { journey?: Journey; compact?: boolean }) {
  const t = useT();
  const stage: Stage | "preview" = journey?.stage ?? "preview";
  const order: Stage[] = ["diagnostic", "practice", "done"];
  const steps: { key: Stage; title: string; desc: string; count?: string }[] = [
    {
      key: "diagnostic",
      title: t.route.diagnostic,
      desc: t.route.diagnosticDesc,
      count: journey ? t.route.count(journey.diagnosticDone, journey.diagnosticTotal) : undefined,
    },
    {
      key: "practice",
      title: t.route.practice,
      desc: t.route.practiceDesc,
      count: journey ? t.route.count(journey.practiceSolved, journey.practiceTotal) : undefined,
    },
    { key: "done", title: t.route.reflection, desc: t.route.reflectionDesc },
  ];
  const currentIndex = stage === "preview" ? -1 : order.indexOf(stage);
  return (
    <nav aria-label={t.route.title}>
      <ol className={`grid grid-cols-3 gap-2 ${compact ? "" : "sm:gap-3"}`}>
        {steps.map((step, index) => {
          const done = currentIndex > index || (stage === "done" && index === 2);
          const current = currentIndex === index && stage !== "done";
          return (
            <li
              key={step.key}
              aria-current={current ? "step" : undefined}
              className={`relative flex min-w-0 flex-col gap-1 rounded-2xl border-2 p-2 sm:p-3 ${
                current ? "border-oq-500 bg-oq-50" : done ? "border-oq-200 bg-white" : "border-stone-200 bg-white/70"
              }`}
            >
              <span className="flex flex-col items-start gap-1 sm:flex-row sm:items-center sm:gap-1.5">
                <span
                  className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-extrabold ${
                    done ? "bg-oq-600 text-white" : current ? "bg-sun-400 text-ink" : "bg-stone-200 text-stone-600"
                  }`}
                  aria-hidden="true"
                >
                  {done ? <Icons.check size={14} strokeWidth={3} /> : index + 1}
                </span>
                <span className="text-[13px] leading-tight font-extrabold break-words text-ink sm:text-sm">{step.title}</span>
              </span>
              {!compact && <span className="hidden text-xs leading-snug text-stone-600 sm:block">{step.desc}</span>}
              {step.count && <span className="text-xs font-semibold text-stone-600 tabular-nums">{step.count}</span>}
              <span className="sr-only">{done ? t.route.done : current ? t.route.current : ""}</span>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
