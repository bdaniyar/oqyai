# OqyAI · Frontend Core (FE-01–03)

Мобильный PWA-тренажёр чтения: диагностика → адаптивная практика с подсказкой, объяснением и цитатой → прогресс → итог. После первой загрузки работает без сети, ответы копятся в локальной очереди и отправляются идемпотентно.

## Запуск

```sh
npm ci --prefix apps/web
npm run dev --prefix apps/web                 # dev, mock-транспорт по умолчанию
VITE_API_MODE=real npm run dev --prefix apps/web   # dev, /api проксируется на 127.0.0.1:8000
```

Режим транспорта:

| Сборка | `VITE_API_MODE` не задан | `mock` | `real` |
|---|---|---|---|
| dev (`vite`) | mock | mock | real |
| production (`vite build`) | **real** (same-origin `/api`) | mock, явно | real |

Production никогда не переключается на mock неявно: в real-сборке mock-чанк и фикстура даже не попадают в бандл. В mock-режиме в шапке виден бейдж «Демо-сервер».

> **Деплой: всегда задавайте `VITE_API_MODE=real` явно.**
> Vite читает env из корня репозитория (`envDir` в `vite.config.ts`). В корневом `.env.example` стоит `VITE_API_MODE=mock`, поэтому после `cp .env.example .env` локальный `.env` или `.env.local` переключит даже production-сборку на mock. Переменная окружения команды имеет приоритет над файлами:
>
> ```sh
> VITE_API_MODE=real npm run build --prefix apps/web
> ```
>
> В Dockerfile задайте `ENV VITE_API_MODE=real` (или `ARG`) перед `npm run build`. Проверка готовой сборки: в `dist/assets/` нет файла `mock-client-*.js`, а в интерфейсе нет бейджа «Демо-сервер».

## Проверки

```sh
npm test --prefix apps/web          # Vitest: golden-трассы движка, хранилище, outbox, транспорт, контракты
npm run typecheck --prefix apps/web
npm run build --prefix apps/web
npx --prefix apps/web playwright install chromium   # один раз
npm run e2e --prefix apps/web       # Playwright на production-сборках, backend выключен
CAPTURE=1 npx playwright test --project evidence    # из apps/web: скриншоты и видео в docs/evidence/
```

Playwright сам собирает production-сборки (`dist-e2e-mock`, `dist-e2e-real`, `dist-e2e-kk`) и поднимает `vite preview`. Эмуляция — Pixel 7 (Chromium, мобильный viewport).

`npm run e2e:fullstack` (нужны PostgreSQL и `E2E_ADMIN_DATABASE_URL`) запускает `e2e/fullstack/` против настоящего FastAPI + PostgreSQL, который отдаёт real-mode PWA с того же origin, и проверяет строки в базе: гость, офлайн-перезагрузки, подсказка, синхронизация, потеря ответа после commit без дублей, серверная проекция навыков.

## Устройство

| Каталог | Что внутри |
|---|---|
| `src/engine/` | Чистый адаптивный движок v1 по `contracts/adaptive-engine.md`: целочисленные баллы, сравнение `e/(2n)` перекрёстным умножением, стабильный tie-break навыков, ближайшая сложность → меньшая → ASCII ID, серии, резервный уровень, исчерпание, replay. Без сети, времени, случайности и locale. |
| `src/api/` | Типы из OpenAPI (`wire.generated.d.ts`), `http-client` (same-origin, Bearer, `no-store`, таймаут, `Retry-After`), `mock-server` — эмуляция серверной транзакции по контракту (любые валидные UUID, откат партии, `duplicate`, все виды `409`, `401/413/422/429/503`), `mock-client` с управляемыми сбоями, строгие runtime-валидаторы. |
| `src/storage/` | Dexie/IndexedDB: `install` (гость, токен, следующий `sequence`), `packs` (неизменяемая версия), `learner` (состояние движка, открытая подсказка, разбор), `attempts` (журнал + статус), `sync`. Ответ = одна транзакция: проверка, что карточка всё ещё следующая, UUID, `sequence`, новое состояние. |
| `src/sync/outbox.ts` | Партии ≤ 25 по `sequence`, один запрос в полёте на вкладку (+ Web Locks между вкладками). Статусы меняются только при ACK, точно совпадающем с партией по длине, ID и порядку, с `last_sequence` ≥ максимума. Повтор тех же событий при потере ответа / 429 / 503 с backoff и `Retry-After`; `sequence_gap` восстанавливается из журнала; `401`, прочие конфликты и `422/413` останавливают отправку с сохранением очереди. Новый гость автоматически не создаётся. Истёкший токен — отправка не начинается. |
| `src/pwa/` | Service Worker с полным версионированным precache (`dist/sw.js` генерирует Vite-плагин в `vite.config.ts`). Навигация отдаёт закэшированную оболочку текущего релиза, ассеты — cache-first. `/api/*`, `/healthz`, `/readyz` и запросы с `Authorization` SW не трогает. Обновление ждёт явного «Обновить». |
| `src/ui/`, `src/i18n/` | Экраны, иконки и визуальная система OqyAI (`journey.ts` — маршрут и прогресс только для чтения); тексты RU/KK через `useT()`. |

«Можно заниматься без интернета» показывается только после того, как SW контролирует страницу, precache текущего релиза полный, а пакет и гость записаны в IndexedDB. Каждый шаг подготовки ограничен по времени: регистрация — 15 с, активация — 30 с, контроль страницы — 10 с. Неудачная установка или precache распознаются сразу. При любой ошибке показывается сообщение и кнопка «Повторить», которая регистрирует SW заново. HTTP-запросы ограничены 15 с вместе с чтением тела. Зависший или оборванный ответ считается сетевой ошибкой, после неё отправка повторяется.

Перед сохранением пакет проверяется полностью: все ограничения схемы `Pack` (точный набор полей, типы, длины, enum, размеры коллекций, `source`) и инварианты публикации (уникальные ID, ссылки, цитата в тексте, порядок диагностики, практика по каждому навыку, ≤ 128 КиБ). Пакет `engine-only` клиент отклоняет: публиковать его нельзя. Строка синхронизации разделяет «сохранено на устройстве» и «подтверждено сервером».

## Языки: русский и казахский

- Интерфейс: `src/i18n/ru.ts` и `src/i18n/kk.ts`. Тип `Messages` требует перевести каждый ключ, а Vitest проверяет, что в казахском каталоге не осталось русских строк.
- Язык выбирается на приветственном экране **до создания гостя**. Выбор сохраняется в `localStorage` до установки, затем закрепляется за профилем (`install.language`). Пакет запрашивается на выбранном языке. После установки язык не переключается: журналы RU и KK не смешиваются, неотправленные ответы не стираются.
- Казахский пакет: `content/packs/reading-kk-demo.v1.json` (`reading-kk-demo` v1, 12 заданий). Его принимают общая JSON Schema, `assertPack` и backend `app.packs.validate_pack`.
- **Шлюз проверки при сборке.** `src/i18n/review-gate.ts` принимает `approved` после человеческой рецензии либо `pilot_approved` после AI-ревью и разрешения капитана. Для обоих статусов обязательны точные идентификаторы и порядок заданий, их полное покрытие, восемь отметок на задачу, а также SHA-256 пакета и словаря.
- Vite передаёт флаги доступности языка и пилота. Пилот отмечен «Сынақ нұсқасы» в выборе языка и в учебном интерфейсе. Неполное или устаревшее подтверждение блокирует production-сборку. `VITE_KK_PREVIEW=1` в real-сборке запрещён.
- Для предпросмотра pending-версии в режиме разработки используйте `VITE_KK_PREVIEW=1 npm run dev --prefix apps/web`. Словарь и задания доступны в `content/reviews/reading-kk-demo.v1.REVIEW.md`. Скрипт `kk-review-sync.mjs` обновляет только pending-манифест.
- Скриншоты интерфейса (360/390/desktop, RU и KK): `CAPTURE=1 npx playwright test --project evidence` и `CAPTURE=1 LANG_CHOICE=kk npx playwright test --project evidence-kk`. Файлы сохраняются в `docs/evidence/ui-v2/`.

## Управление mock в браузере

В mock-режиме состояние «сервера» лежит в `localStorage` (`oqyai.mock-server.v1`) и переживает перезагрузку. Для демо и E2E доступен `window.__oqyaiMock`:

```js
__oqyaiMock.enqueueFault("lose_receipt")   // также: network_before, incomplete_ack, reorder_ack, rate_limited, unavailable, unauthorized
__oqyaiMock.expireGuests()
__oqyaiMock.state()
```

Сеть в mock-режиме эмулируется через `navigator.onLine`. Офлайн-перезагрузка при этом настоящая: оболочку отдаёт Service Worker.

## Известные ограничения

- Playwright проверяет real-транспорт и на управляемых сетевых сбоях, и на настоящих FastAPI и PostgreSQL через `npm run e2e:fullstack`.
- Smoke на физическом телефоне по HTTPS ещё не проводился. Проверено в эмуляции Pixel 7 / Chromium.
- Схема IndexedDB — v1, миграций пока нет. Обновление SW между релизами в E2E не проверялось: новый воркер ждёт явного подтверждения и не трогает IndexedDB.
- Фоновой отправки при закрытой вкладке нет — по ТЗ это не требуется.
