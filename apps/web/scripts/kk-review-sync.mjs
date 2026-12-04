#!/usr/bin/env node
/**
 * Keeps the PENDING Kazakh review manifest and reviewer sheet in step with the
 * draft pack and interface dictionary (hashes, task list). Refuses to touch an
 * approved manifest: changing approved content needs a new human review.
 * Never fills reviewer, date or checks.
 *
 *   node apps/web/scripts/kk-review-sync.mjs
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const packPath = "content/packs/reading-kk-demo.v1.json";
const dictionaryPath = "apps/web/src/i18n/kk.ts";
const manifestPath = "content/reviews/reading-kk-demo.v1.review.json";
const sheetPath = "content/reviews/reading-kk-demo.v1.REVIEW.md";

const sha256 = (path) => createHash("sha256").update(readFileSync(resolve(root, path))).digest("hex");
const CHECKS = {
  text_language: "Мәтін мен сұрақ сауатты, табиғи қазақ тілінде жазылған",
  single_answer: "Тек бір нұсқа дұрыс және мәтінмен дәлелденеді",
  distractors: "Қате нұсқалар сенімді, бірақ мәтінмен жоққа шығарылады",
  hint: "Кеңес жауапты ашпай, мәтіннен іздеуге бағыттайды",
  explanation: "Түсіндірме дұрыс және түсінікті",
  evidence: "Дәйексөз жауапты растайды",
  age_appropriate: "Мазмұн 7–9 сынып оқушыларына лайық",
  skill_and_level: "Тапсырма көрсетілген дағды мен деңгейге сәйкес",
};

const previous = existsSync(resolve(root, manifestPath)) ? JSON.parse(readFileSync(resolve(root, manifestPath), "utf8")) : null;
if (previous?.status === "approved" || previous?.status === "pilot_approved") {
  console.error("Manifest authorizes release. Review content changes before updating its hashes; not modified.");
  process.exit(1);
}

const pack = JSON.parse(readFileSync(resolve(root, packPath), "utf8"));
const packSha = sha256(packPath);
const dictionarySha = sha256(dictionaryPath);
const contentChanged = previous && (previous.pack_sha256 !== packSha || previous.ui_dictionary?.sha256 !== dictionarySha);

const manifest = {
  manifest_version: 2,
  pack_id: pack.pack_id,
  pack_version: pack.pack_version,
  language: pack.language,
  pack_file: packPath,
  pack_sha256: packSha,
  status: "pending_review",
  authorship: {
    human_authored: false,
    ai_generated: true,
    drafted_by: "Claude Opus 5.5 (AI coding assistant) in development sessions, 2026-11-25/26",
    pipeline: "Written directly in the session; not produced by tools/content and no live LLM API call.",
    sources: "Original fictional functional-literacy texts written for OqyAI and labelled in the text as educational examples.",
    revisions: [
      "2026-11-26: captain's preliminary AI-assisted language review applied (p-li-03 grammar, p-in-01 bus number, p-in-03 stop definition, skill label, fictional-text labels). This is not a human approval.",
    ],
  },
  ui_dictionary: { file: dictionaryPath, sha256: dictionarySha, reviewed: null },
  review: {
    required: "A fluent Kazakh reviewer approves every text, question, option, answer key, hint, explanation and the KK interface dictionary.",
    reviewer: null,
    reviewed_at: null,
    notes: "",
  },
  checklist_items: CHECKS,
  tasks: pack.tasks.map((task) => ({
    task_id: task.id,
    skill: task.skill,
    difficulty: task.difficulty,
    phase: task.phase,
    // Content changes reset partial checks; otherwise keep a reviewer's progress.
    checks: Object.fromEntries(
      Object.keys(CHECKS).map((key) => {
        const kept = contentChanged ? null : previous?.tasks?.find((item) => item.task_id === task.id)?.checks?.[key];
        return [key, kept ?? null];
      }),
    ),
  })),
};
writeFileSync(resolve(root, manifestPath), JSON.stringify(manifest, null, 2) + "\n");

// Interface dictionary side by side (Node >= 22.18 strips TypeScript types on import).
const [{ ru }, { kk }, { coachMessages }] = await Promise.all(
  ["ru", "kk", "coach"].map((name) => import(pathToFileURL(resolve(root, `apps/web/src/i18n/${name}.ts`)).href)),
);
const cell = (text) => String(text).replaceAll("|", "\\|").replaceAll("\n", " ");
/** Strings are shown as written; functions as their template, e.g. «${skill}» … */
const render = (value) => {
  if (typeof value === "function") {
    const source = value.toString().replace(/\s+/g, " ");
    return source.includes("`") ? source.slice(source.indexOf("`"), source.lastIndexOf("`") + 1) : source;
  }
  return value;
};
function flatten(node, path = "") {
  if (typeof node === "function" || typeof node !== "object" || node === null) return [[path, render(node)]];
  return Object.entries(node).flatMap(([key, value]) => flatten(value, path ? `${path}.${key}` : key));
}
const kkRows = new Map(flatten(kk));
const uiLines = [
  `## Интерфейс (\`apps/web/src/i18n/kk.ts\`) — ${kkRows.size} жол`,
  "",
  "Функциялы жолдар үлгі түрінде көрсетілген: `${…}` — қолданба қоятын мән (дағды атауы, сан). Әр жолды қазақша аудармамен салыстырып, түзетулерді `kk.ts` файлына енгізіңіз.",
  "",
  "| Кілт | Русский | Қазақша |",
  "|---|---|---|",
  ...flatten(ru).map(([key, value]) => `| \`${key}\` | ${cell(value)} | ${cell(kkRows.get(key) ?? "—")} |`),
  "",
  "- [ ] Интерфейс сөздігінің барлық жолы тексерілді (қателер, офлайн/синхрондау мәтіндері, түсіндірмелер мен прогресс)",
  "",
];
const coachRu = coachMessages("ru");
if (coachRu) {
  uiLines.push("> AI-наставник (экран «Прогресс») әзірге тек орысша: қазақ тілінде тек жергілікті кеңес көрсетіледі.", "");
}

const skillName = { locate_information: "Ақпаратты табу", main_idea: "Негізгі ой", inference: "Мәтіннен қорытынды жасау" };
const lines = [
  "# Қазақ тіліндегі жинақты тексеру парағы · reading-kk-demo v1",
  "",
  "> **Статус: тексерілмеген (pending_review).** Мәтіндер, тапсырмалар және интерфейс сөздігі ИИ-ассистентпен дайындалған жоба. Капитанның ИИ көмегімен жасалған алдын ала тілдік ескертулері енгізілді — бұл адамның мақұлдауы емес. Қазақ тілін еркін меңгерген адам тексеріп, мақұлдағанға дейін KK тілі оқушыларға көрсетілмейді және production-ға жүктелмейді.",
  "",
  "## Қалай тексеру керек / Как проверять",
  "",
  "1. Интерфейсті жобалық режимде ашу / предпросмотр: `VITE_KK_PREVIEW=1 npm run dev --prefix apps/web`, затем «Қазақша».",
  "2. Әр тапсырманы төмендегі тізім бойынша тексеру; түзетулер `content/packs/reading-kk-demo.v1.json` және `apps/web/src/i18n/kk.ts` файлдарына енгізіледі, содан кейін `node apps/web/scripts/kk-review-sync.mjs` (хэштерді жаңартады, белгілерді тазартады).",
  "3. Мақұлдау: `content/reviews/reading-kk-demo.v1.review.json` ішінде әр тапсырманың сегіз тармағын `true`, `review.reviewer` (аты-жөні), `review.reviewed_at` (YYYY-MM-DD), `ui_dictionary.reviewed: true`, `status: \"approved\"` — тек рецензенттің өзі немесе оның нақты шешімі бойынша.",
  "4. `npm test --prefix apps/web` және `npm run build --prefix apps/web`: мақұлдау толық емес немесе хэш сәйкес келмесе, жинақ сәтсіз аяқталады.",
  "",
  `Хэштер: pack \`${packSha}\` · kk.ts \`${dictionarySha}\``,
  "",
  "Тексеру тармақтары: " + Object.values(CHECKS).join("; ") + ".",
  "",
];
lines.push(...uiLines);
for (const passage of pack.passages) {
  lines.push(`## Мәтін \`${passage.id}\` — ${passage.title}`, "", "> " + passage.text.replaceAll("\n\n", "\n>\n> "), "", `_Дереккөз: ${passage.source.reference}_`, "");
  for (const task of pack.tasks.filter((item) => item.passage_id === passage.id)) {
    lines.push(
      `### \`${task.id}\` · ${skillName[task.skill]} · ${task.difficulty}-деңгей · ${task.phase === "diagnostic" ? "диагностика" : "жаттығу"}`,
      "",
      `**Сұрақ:** ${task.question}`,
      "",
      ...task.options.map((option) => `- ${option.id === task.correct_option_id ? "✅" : "▫️"} \`${option.id}\` ${option.text}`),
      "",
      `**Кеңес:** ${task.hint}`,
      "",
      `**Түсіндірме:** ${task.explanation}`,
      "",
      `**Дәйексөз:** «${task.evidence.quote}»`,
      "",
      ...Object.values(CHECKS).map((label) => `- [ ] ${label}`),
      "",
    );
  }
}
writeFileSync(resolve(root, sheetPath), lines.join("\n"));
console.log(`pending manifest synced: pack ${packSha.slice(0, 12)}, dictionary ${dictionarySha.slice(0, 12)}, ${manifest.tasks.length} tasks`);
