# OqyAI — читательская грамотность без стабильного интернета

**Órleu Hack 2026 · Кейс №3 «Образование» · Команда 428a · Алматы, Казахстан**

[Рабочий прототип](https://oqyai.onrender.com/) · [Демонстрационное видео](https://youtu.be/GO-xv78ofKo) · [Техническая документация](docs/DEPLOY.md)

**26 заданий · 2 языка · Offline-first PWA · 576 тестов в основных наборах · 7/7 CI jobs**

> Релиз от 27.11.2026: [production commit `19e3674`](https://github.com/hackathon-kz/orleu-hack-2026-190-428a/commit/19e36743e87060ff786b66413675c5350961e564). Русская версия и казахский пилот доступны на публичном HTTPS-сайте. Приложение не требует обязательной регистрации.

## Проблема и решение

Ученикам 7–9 классов важно научиться извлекать информацию, понимать главную мысль и делать обоснованные выводы из повседневных текстов. Нестабильный интернет, особенно в сельских школах, затрудняет использование онлайн-тренажёров.

OqyAI подбирает учебный маршрут по результатам короткой диагностики трёх навыков. Учебные тексты моделируют реальные ситуации: объявления, расписания, инструкции, сравнение условий. После первой загрузки занятия продолжаются без сети; ответы автоматически синхронизируются при восстановлении подключения.

## Как проверить прототип

1. Откройте [OqyAI](https://oqyai.onrender.com/) и выберите русский или казахский язык в новом гостевом профиле.
2. Дождитесь загрузки пакета и готовности к офлайн-работе. Пройдите три диагностических задания.
3. Посмотрите, как выбираются навык и сложность следующего задания; используйте подсказку и изучите объяснение с цитатой.
4. Отключите интернет, перезагрузите страницу и ответьте на задание. Прогресс и очередь сохраняются на устройстве.
5. Включите сеть и проверьте подтверждение синхронизации.
6. На экране «Прогресс» посмотрите локальную стратегию чтения. В русском интерфейсе доступна отдельная демонстрация AI Coach на синтетическом профиле.

Для первого посещения нужен интернет. Бесплатный Render после простоя может запускаться около минуты. Для знакомства с другим языком используйте новый браузерный профиль, не удаляя незавершённые учебные данные.

## Как устроен OqyAI

| Компонент | Что делает | Где |
|---|---|---|
| **Gemini для подготовки заданий** | Редактор запускает CLI: Gemini по исходному тексту предлагает черновик задания (вопрос, 4 варианта, подсказка, объяснение, цитата). Черновик проходит строгую автоматическую проверку. В учебном маршруте используется готовый пакет, а не запросы к Gemini. | [tools/content](tools/content/README.md) |
| **Контроль качества контента** | Четыре задания RU v2 прошли редактуру и одобрение капитана. KK v1 опубликован как AI-reviewed pilot с разрешения капитана, без профессиональной Human Review. Допуск привязан к хешам и проверкам. | [content/](content/README.md) |
| **Детерминированный Adaptive Learning Engine** | Одни и те же правила на клиенте (TypeScript) и сервере (Python): баллы, серии, уровни 1–3, выбор слабого навыка среди тех, где остались задания, ближайшая доступная сложность. Без случайности, сети и LLM. Обе реализации проверяются общими эталонными трассами. | [contracts/adaptive-engine.md](contracts/adaptive-engine.md) |
| **Offline-first PWA** | Service Worker кэширует приложение, задания хранятся в IndexedDB. Ответы пишутся локально в одной транзакции и уходят в очередь синхронизации: без дублей, с повтором после потери связи. | [apps/web](apps/web/README.md) |
| **AI Coach для демонстрационных профилей** | На экране «Прогресс» кнопка запрашивает у Gemini совет для одного из двух **вымышленных** профилей. Данные учеников в Gemini не отправляются. В production включается только секретами хостинга. | [docs/ai-coach](docs/ai-coach/README.md) |
| **Локальные рекомендации для настоящих профилей** | Для реального ученика стратегия чтения вычисляется в браузере по состоянию движка — офлайн и без внешних сервисов. | [apps/web](apps/web/README.md) |

Чего OqyAI не делает: не генерирует задания для ученика на лету, не работает с LLM офлайн и не измеряет уровень грамотности. Итог — результат тренировки на небольшом наборе заданий. Статистики использования и результатов исследований у проекта нет.

## Языки

| Язык | Интерфейс | Пакет | Статус |
|---|---|---|---|
| Русский | полный | `reading-ru-demo` v2 — 14 заданий (10 базовых + 4 подготовлены с Gemini и одобрены капитаном) | доступен |
| Қазақша | полный словарь | `reading-kk-demo` v1 — 12 заданий на 4 учебных текстах | **Сынақ нұсқасы** · пилот после AI-ревью и разрешения капитана |

Статус `pilot_approved` фиксирует AI-ревью и разрешение капитана. Статус `approved` зарезервирован для человеческой рецензии. Frontend и backend сверяют идентификаторы и порядок заданий, восемь отметок на каждое задание и SHA-256 пакета и словаря. Устаревший или неполный манифест блокирует релиз. [Отчёт AI-ревью](content/reviews/reading-kk-demo.v1.AI-REVIEW.md) · [лист рецензента](content/reviews/reading-kk-demo.v1.REVIEW.md).

## Архитектура

```mermaid
flowchart LR
    U["Ученик · PWA"] --> SW["Service Worker"]
    U --> IDB["IndexedDB · пакет, прогресс, очередь"]
    U --> AE["Адаптивный движок TypeScript"]
    IDB -->|"При восстановлении сети"| API["FastAPI · Python"]
    API --> PG["Neon PostgreSQL"]
    API -->|"Только синтетический профиль"| G["Gemini · AI Coach"]
    ED["Редакторский CLI"] --> G2["Gemini · черновик задания"]
    G2 --> V["Валидация и редакторское решение"]
    V --> P["Версионированный пакет"]
    P --> API
```

**Offline-first:** Service Worker кэширует оболочку, IndexedDB хранит пакет и попытки. Одинаковые детерминированные правила в TypeScript и Python обеспечивают воспроизводимость адаптации: 2 балла за правильный ответ без подсказки, 1 — с подсказкой, 0 — за неверный. Движок выбирает наиболее слабый из навыков с оставшимися заданиями и ближайший доступный уровень 1–3. Сервер применяет упорядоченные попытки транзакционно; точный повтор после потери подтверждения не создаёт дубликат.

## Стек

Python 3.12, FastAPI, Pydantic, async SQLAlchemy, Alembic, PostgreSQL 16, uv, Pytest. React 19, TypeScript, Vite, Tailwind CSS, Dexie (IndexedDB), Service Worker, Vitest, Playwright. Google Gemini (`google-genai`) — для редакторского CLI и демо AI Coach. Docker, Docker Compose, GitHub Actions, Render (бесплатный тариф).

## Как запустить

```sh
git clone https://github.com/hackathon-kz/orleu-hack-2026-190-428a.git oqyai
cd oqyai
```

### Весь продукт одной командой (Docker)

```sh
docker compose up --build
```

Открыть `http://127.0.0.1:8000`. Контейнер `app` дожидается базы, применяет миграции, идемпотентно публикует RU v2 и пилот KK v1 и отдаёт API вместе с production-сборкой PWA (`VITE_API_MODE=real`). Данные хранятся в томе `postgres_data`; полный сброс — `docker compose down -v`. Порты слушают только loopback; при конфликте задайте `APP_PORT` и `POSTGRES_PORT`.

### Локально без Docker

Понадобятся [uv](https://docs.astral.sh/uv/), Python 3.12 (uv поставит сам), Node.js 22.12+ и PostgreSQL 16 на `127.0.0.1:55432` с пользователем `oqyai/oqyai` — можно поднять только базу: `docker compose up -d --wait db`.

```sh
uv sync --project apps/api --locked
npm ci --prefix apps/web
VITE_API_MODE=real npm run build --prefix apps/web
DATABASE_URL=postgresql://oqyai:oqyai@127.0.0.1:55432/oqyai \
OQYAI_WEB_DIST="$PWD/apps/web/dist" \
OQYAI_SEED_PACKS="$PWD/content/packs/reading-ru-demo.v2.json,$PWD/content/packs/reading-kk-demo.v1.json" \
  uv run --locked --directory apps/api python -m app.serve
```

Это тот же запуск, что в контейнере: миграции, seed, затем uvicorn на `http://127.0.0.1:8000`. Офлайн-режим работает на `localhost` и по HTTPS.

### Разработка интерфейса

```sh
npm run dev --prefix apps/web                       # mock API, backend не нужен
VITE_API_MODE=real npm run dev --prefix apps/web    # /api проксируется на 127.0.0.1:8000
```

В dev-режиме по умолчанию включён mock (бейдж «Демо-сервер»). Production-сборка без явного режима использует real-транспорт, а для деплоя `VITE_API_MODE=real` задаётся явно: локальный `.env` из `.env.example` содержит `mock`. Подробнее — в [apps/web/README.md](apps/web/README.md) и [apps/api/README.md](apps/api/README.md).

## Результаты проверок

| Набор | Пройдено |
|---|---:|
| Backend Pytest | 159 |
| PostgreSQL integration | 20 |
| AI content | 132 |
| Frontend Vitest | 265 |
| **Всего в четырёх наборах** | **576** |

Все семь CI jobs на [финальном merge-коммите](https://github.com/hackathon-kz/orleu-hack-2026-190-428a/commit/19e36743e87060ff786b66413675c5350961e564) успешны: [Foundation](https://github.com/hackathon-kz/orleu-hack-2026-190-428a/actions/runs/45950824511), [PostgreSQL](https://github.com/hackathon-kz/orleu-hack-2026-190-428a/actions/runs/45950824690), [AI Content](https://github.com/hackathon-kz/orleu-hack-2026-190-428a/actions/runs/45950824590), [Full-stack и релиз](https://github.com/hackathon-kz/orleu-hack-2026-190-428a/actions/runs/45950824506).

Дополнительно пройдены браузерные E2E, реальный Docker smoke, проверки pending/pilot и двуязычный full-stack E2E с PostgreSQL. По итоговому отчёту приёмки на публичном релизе проверены RU v2 и KK v1, офлайн-перезагрузка, сохранение подсказки и ответа, последующая синхронизация. Капитан подтвердил успешную проверку на физическом телефоне; модель и версия браузера не зафиксированы. [Приёмка интеграции #8](https://github.com/hackathon-kz/orleu-hack-2026-190-428a/issues/8) · [Приёмка KK #10](https://github.com/hackathon-kz/orleu-hack-2026-190-428a/issues/10).

### Воспроизведение тестов

```sh
uv run --project apps/api --locked pytest apps/api/tests
TEST_DATABASE_URL=postgresql+asyncpg://oqyai:oqyai@127.0.0.1:55432/oqyai \
  uv run --project apps/api --locked pytest apps/api/integration_tests
npm test --prefix apps/web
npm run build --prefix apps/web
npx --prefix apps/web playwright install chromium                     # один раз
npm run e2e --prefix apps/web                                         # production-сборки без backend: mock, перехват real-транспорта, KK-предпросмотр
E2E_ADMIN_DATABASE_URL=postgresql://oqyai:oqyai@127.0.0.1:55432/postgres \
  npm run e2e:fullstack --prefix apps/web                             # настоящий FastAPI + PostgreSQL + PWA
docker compose config --quiet
```

`e2e:fullstack` на каждый прогон создаёт отдельную базу `oqyai_e2e_<время>`, собирает PWA в real-режиме и запускает тот же `app.serve`, что и контейнер. Сценарии проверяют не только интерфейс, но и строки PostgreSQL:
- создание гостя и загрузку пакета;
- контроль Service Worker и офлайн-перезагрузки;
- подсказку, которая переживает перезагрузку;
- возврат сети и синхронизацию;
- потерю ответа после commit и точный повтор (`duplicate`, без новой строки);
- совпадение серверной проекции навыков с клиентским движком;
- строгий SPA-fallback.

В CI (`.github/workflows/fullstack.yml`) это идёт вместе со сборкой Docker-образа и smoke-проверкой Compose-стека.

Pytest и Vitest читают общие данные из [contracts/fixtures](contracts/fixtures/). [OpenAPI](contracts/openapi.yaml) описывает HTTP, [JSON Schema](contracts/schemas/wire.v1.schema.json) задаёт модели данных, [спецификация движка](contracts/adaptive-engine.md) задаёт ожидаемые переходы и правила синхронизации. Пакет `reading-ru-demo.v1.json` проходит требования публикации. `engine-only.v1.json` предназначен только для тестов и не подходит для seed.

## Статус и ограничения

- **Хостинг:** бесплатный Render. Сервис засыпает после ~15 мин простоя и просыпается около минуты — перед показом откройте ссылку заранее. Бесплатная PostgreSQL на Render истекает через 30 дней (вариант без срока — Neon, см. [docs/DEPLOY.md](docs/DEPLOY.md)).
- **AI Coach в production:** на https://oqyai.onrender.com/ ключ Gemini задан в секретах Render, и 27.11.2026 оба демонстрационных профиля вернули ответ Gemini (2 запроса, [результат проверки](apps/web/docs/evidence/production/production-check.json)). Если Gemini недоступен или превышена квота, кнопка показывает понятное сообщение, а локальная рекомендация остаётся видна. Gemini Free Tier ограничен квотами Google.
- **Казахская локализация** доступна с отметкой пилота. Профессиональная языковая рецензия ожидается. Подсказки и стратегии в разборе работают на казахском. Демо AI Coach доступно на русском.
- **Гостевой профиль** живёт на одном устройстве; переноса между устройствами нет. Токен действует 7 дней; после истечения ответы остаются на устройстве, отправка останавливается.
- **Физический телефон:** капитан подтвердил успешную ручную проверку 27.11.2026 (см. итоговый комментарий в [Issue #8](https://github.com/hackathon-kz/orleu-hack-2026-190-428a/issues/8)); модель устройства и подробный протокол не зафиксированы. Журнал `docs/DEPLOY.md` отражает более ранний этап.
- **Лимиты запросов** считаются по адресу прокси хостинга, а не клиента — подробности в [docs/DEPLOY.md](docs/DEPLOY.md#доверенный-прокси-и-лимиты-запросов).

## AI-01 · Русский пакет v2

В [RU v2](content/packs/reading-ru-demo.v2.json) входят 10 заданий из v1 и четыре новых задания для практики. Капитан одобрил четыре редакторские версии. Исходные ответы Gemini, правки и решения доступны из [подборки заданий](content/drafts/reading-ru-demo.v2.manual-review.md) и [манифеста публикации](content/reviews/reading-ru-demo.v2.manifest.json). Ключ Gemini необходим редакторскому CLI и онлайн-демонстрации AI Coach, но не основному учебному маршруту. Ученики работают с готовым пакетом.

### Импорт RU v2 в production

Из корня checkout, содержащего пакет, задайте `DATABASE_URL` через секреты production-окружения. Примените миграции и импортируйте пакет из опубликованного файла.

```sh
uv run --project apps/api --locked alembic -c apps/api/alembic.ini upgrade head
uv run --locked --directory apps/api python -m app.packs \
  --file ../../content/packs/reading-ru-demo.v2.json
```

Повторный импорт идентичного файла безопасен. `GET /api/v1/demo/pack?language=ru` должен вернуть `pack_version: 2`. Гости с ранее закреплённой v1 продолжают работу на v1. [Редакторский CLI и проверка пакета](tools/content/README.md)

Render и Compose используют `OQYAI_SEED_PACKS=/app/content/packs/reading-ru-demo.v2.json,/app/content/packs/reading-kk-demo.v1.json`. Локальную сборку проверяет `ALLOW_HTTP=1 KK_STATE=pilot_approved scripts/verify-release.sh http://127.0.0.1:8000 2`. Для обновления действующего Render-сервиса с Neon применяйте [инструкцию повторного деплоя](docs/DEPLOY.md#повторный-деплой).

## AI-02 · Наставник на экране прогресса

- **AI Content Generation** помогает редактору готовить задания Gemini. В учебный пакет попадают версии после ручного одобрения.
- **Adaptive Learning Engine** по результатам ответов выбирает навык, сложность и следующее задание.
- **AI Study Coach** по отдельной кнопке запрашивает совет Gemini для одного из двух вымышленных профилей. В запросе браузера только ID примера.
- **Локальная рекомендация** показывает стратегию чтения по результату движка. Она доступна офлайн, при выключенном Gemini и пока передача учебных данных не согласована.

[Запуск, настройки и контракт AI-02](docs/ai-coach/README.md)

## Переменные окружения

[.env.example](.env.example) содержит локальные демонстрационные значения. Настоящие ключи, токены и пароли храните в своём окружении.

## Структура проекта

- `apps/api/` — FastAPI, Alembic, Pytest; `app/serve.py` — production-запуск, `app/spa.py` — отдача PWA с того же origin.
- `apps/web/` — PWA, mock-транспорт, Vitest и Playwright (`e2e/fullstack/` — сценарии на настоящем backend).
- `contracts/` — OpenAPI, JSON Schema и общие фикстуры.
- `content/` — опубликованные RU v2 и KK v1 (пилот), версионированные пакеты, исходные тексты, решения рецензентов.
- `tools/content/` — Gemini CLI, автоматическая валидация и ручное одобрение.
- `Dockerfile`, `compose.yaml`, `render.yaml`, `docs/DEPLOY.md` — образ, локальный стек и бесплатный HTTPS-деплой.
- `.github/workflows/` — CI: Foundation, интеграция backend с PostgreSQL, Playwright, Docker и AI content checks.
- `PHASE_0_PLAN.md` и `PHASE_0_CONTRACTS.md` — план и материалы архитектурного ревью.

## Использование AI и сторонних инструментов

При разработке применялись OpenAI Codex, ChatGPT и Claude Code. Google Gemini API используется в редакторском pipeline и демонстрационном AI Coach. Исходный код, зависимости, тесты, манифесты контента и история PR сохранены в официальном репозитории. Стек и библиотеки перечислены выше; основной маршрут работает без вызовов LLM. Казахский пакет прошёл AI-ревью и техническую валидацию, профессиональная языковая и педагогическая рецензия остаётся будущим этапом.

## Команда 428a

| Участник | GitHub | Роль |
|---|---|---|
| D1 | [@bdaniyar](https://github.com/bdaniyar) | Капитан |
| D2 | [@imankai](https://github.com/imankai) | Участник команды |
| D3 | [@Nurkanat-com](https://github.com/Nurkanat-com) | Участник команды |
| D4 | [@abaim06](https://github.com/abaim06) | Участник команды |

Город: Алматы, Казахстан. История реализации и распределение технических задач — в [Issues](https://github.com/hackathon-kz/orleu-hack-2026-190-428a/issues?q=is%3Aissue) и [Pull Requests](https://github.com/hackathon-kz/orleu-hack-2026-190-428a/pulls?q=is%3Apr).

## Перспективы

Расширение банка заданий, профессиональная рецензия казахской локализации, тестирование в школах с нестабильной связью, оценка образовательного эффекта и подключение дополнительных LLM-провайдеров через адаптеры. Это планы, а не заявленные результаты текущего MVP.
