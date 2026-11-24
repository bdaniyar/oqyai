# OqyAI

Offline-first тренажёр функциональной грамотности в чтении для 7–9 классов. Проект команды Órleu Hack 2026.

## Запуск Foundation

Понадобятся [uv](https://docs.astral.sh/uv/), Python 3.12 (uv может его установить), Node.js 22.12+ в ветке 22 и npm. Docker Compose нужен для локальной PostgreSQL.

### Frontend на mock API

Из корня репозитория:

```sh
npm ci --prefix apps/web
npm run dev --prefix apps/web
```

Открыть `http://localhost:5173`. Mock-транспорт включён по умолчанию. На странице видна загрузка общего пакета заданий при выключенном FastAPI. Для явного выбора можно передать `VITE_API_MODE=mock` или `VITE_API_MODE=real` из окружения либо `.env.local` в корне репозитория. Real-транспорт пока задаёт точку подключения для Frontend Core.

### Backend

Из корня репозитория:

```sh
uv sync --project apps/api --locked
uv run --project apps/api --locked uvicorn app.main:app --app-dir apps/api --port 8000
```

В другом терминале `curl --fail http://127.0.0.1:8000/healthz` возвращает `{"status":"ok"}`. Маршрут работает без базы данных и ключей LLM.

### Локальная PostgreSQL

```sh
docker compose up -d --wait db
docker compose exec -T db psql -U oqyai -d oqyai -c 'SELECT 1;'
DATABASE_URL=postgresql+asyncpg://oqyai:oqyai@127.0.0.1:55432/oqyai \
  uv run --project apps/api --locked alembic -c apps/api/alembic.ini current
```

Compose слушает только на loopback. Значения в [.env.example](.env.example) предназначены для локальной разработки. Если порт занят, задайте свой `POSTGRES_PORT` и тот же порт в `DATABASE_URL`. В Foundation Alembic настроен для подключения, а первая миграция и импорт пакетов входят в Backend Core. Для остановки базы выполните `docker compose stop db`.

## Проверки

```sh
uv run --project apps/api --locked pytest apps/api/tests
npm test --prefix apps/web
npm run build --prefix apps/web
docker compose config --quiet
```

Pytest и Vitest читают общие данные из [contracts/fixtures](contracts/fixtures/). [OpenAPI](contracts/openapi.yaml) описывает HTTP, [JSON Schema](contracts/schemas/wire.v1.schema.json) задаёт модели данных, [спецификация движка](contracts/adaptive-engine.md) задаёт ожидаемые переходы и правила синхронизации. Пакет `reading-ru-demo.v1.json` проходит требования публикации. `engine-only.v1.json` предназначен только для тестов и не подходит для seed. Одно задание в [плане Phase 0](PHASE_0_PLAN.md) служит иллюстрацией формы.

## Передача в Core

Foundation готов к передаче, когда точки входа запускаются, оба тестовых раннера читают одни fixtures, а D1 и D2 принимают общий контракт в ревью. D1 владеет `apps/api/` и ведёт общие `contracts/`, D2 владеет `apps/web/` и ревьюит контракты. Изменения после фиксации v1 проходят совместное ревью со схемой, фикстурами и изменениями ожидаемого поведения.

Транзакционный sync с реальной PostgreSQL, полная перезагрузка без сети и воспроизведение расчёта адаптации двумя движками входят в Core. Гостевой токен действует семь дней. При истечении токена учебные попытки и закреплённая версия пакета остаются локально. Если есть неподтверждённые попытки, клиент останавливает синхронизацию и показывает статус, автоматическое создание нового гостя не применяется.

Параллельно с Core D2 проверяет офлайн-перезагрузку на целевом телефоне при первом готовом PWA-срезе. D1 проверяет доступ к публичному HTTPS-хостингу, базе и одному LLM API. Эти проверки можно начать отдельно от приёмки Foundation.

### AI-01 — редакторский маршрут P0

Позднее AI-01 добавит операторский инструмент подготовки пакета с тремя действиями. Ожидаемая последовательность запуска:

1. **Сгенерировать** черновик из указанного редактором текста, навыка, сложности, класса и языка. Вход содержит материал с подтверждённым источником, модель получает только этот материал и метаданные задания. Запуск сохраняет структурированный результат или причину отказа.
2. **Проверить и одобрить** черновик. Инструмент применяет `AIDraft` и проверяет связи полей и цитату. Редактор вручную подтверждает один правильный ответ, подсказку, объяснение, язык и возрастную уместность. Отчёт фиксирует источник, версии модели и промпта, время и решение редактора.
3. **Опубликовать** проверенное задание в новой неизменяемой версии пакета. Импорт проходит проверку схемы и готовности к публикации. Smoke проверяет получение новой версии и прохождение задания без сети.

Предлагаемая точка входа для AI-01 приведена ниже. Эти команды относятся к следующей задаче. Команда `approve` подтверждает результат ручной проверки, а `publish` сверяет отчёт с черновиком и создаёт новую версию.

```sh
uv run python -m app.content generate --source editor-text.txt --source-id library-01 \
  --skill inference --difficulty 2 --grade 8 --language ru --out draft.json
uv run python -m app.content approve --draft draft.json --out review.json
uv run python -m app.content publish --draft draft.json --review review.json \
  --base-pack reading-ru.v1.json --out reading-ru.v2.json
```

Приёмка AI-01 включает воспроизводимый запуск из `apps/api/` с отчётом и опубликованным результатом, желательно с демонстрацией генерации. Ключ провайдера нужен только редакторскому инструменту. Данные учеников в запросы LLM не передаются.
