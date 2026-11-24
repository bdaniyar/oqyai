# OqyAI — схемы и общие фикстуры Phase 0

[Основной план](PHASE_0_PLAN.md)

Этот документ сохраняет примеры архитектурного ревью. Для реализации используйте [OpenAPI](contracts/openapi.yaml), [схемы](contracts/schemas/wire.v1.schema.json) и [фикстуры](contracts/fixtures/) из Foundation.

## JSON Schema v1

Для HTTP и валидации выбираем схемы из `$defs` по имени. `Pack`, `GuestRequest`, `Guest`, `SyncRequest`, `SyncReceipt` и `ApiError` описывают wire-форматы. `AIDraft` описывает внутренний черновик. Статусы `/healthz` и `/readyz` используют одно поле `status` со значениями из плана. Для отправки провайдеру схема черновика может быть приведена к поддерживаемому подмножеству JSON Schema с сохранением серверной валидации.

Связи между ID, совпадение источника и цитаты, уникальность ID внутри составных объектов, порядок попыток и соответствие ACK запросу проверяются отдельно. Диагностические ID обязаны ссылаться на задания уровня 2, ровно по одному на навык в зафиксированном порядке. Активная версия пакета содержит хотя бы одно практическое задание по каждому навыку. Для компактной тестовой фикстуры ниже практическая ветка намеренно ограничена одним навыком.

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$defs": {
    "Id": {"type": "string", "minLength": 1, "maxLength": 64, "pattern": "^[A-Za-z0-9_-]+$"},
    "Uuid": {"type": "string", "format": "uuid"},
    "Skill": {"enum": ["locate_information", "main_idea", "inference"]},
    "Option": {"type": "object", "properties": {"id": {"$ref": "#/$defs/Id"}, "text": {"type": "string", "minLength": 1, "maxLength": 160}}, "required": ["id", "text"], "additionalProperties": false},
    "Evidence": {"type": "object", "properties": {"quote": {"type": "string", "minLength": 1, "maxLength": 1800}}, "required": ["quote"], "additionalProperties": false},
    "Passage": {"type": "object", "properties": {"id": {"$ref": "#/$defs/Id"}, "title": {"type": "string", "minLength": 1, "maxLength": 150}, "text": {"type": "string", "minLength": 1, "maxLength": 1800}, "source": {"type": "object", "properties": {"kind": {"enum": ["original", "licensed", "public_domain"]}, "reference": {"type": "string", "minLength": 1, "maxLength": 400}}, "required": ["kind", "reference"], "additionalProperties": false}}, "required": ["id", "title", "text", "source"], "additionalProperties": false},
    "Task": {"type": "object", "properties": {"id": {"$ref": "#/$defs/Id"}, "passage_id": {"$ref": "#/$defs/Id"}, "phase": {"enum": ["diagnostic", "practice"]}, "skill": {"$ref": "#/$defs/Skill"}, "difficulty": {"type": "integer", "minimum": 1, "maximum": 3}, "question": {"type": "string", "minLength": 1, "maxLength": 240}, "options": {"type": "array", "items": {"$ref": "#/$defs/Option"}, "minItems": 4, "maxItems": 4}, "correct_option_id": {"$ref": "#/$defs/Id"}, "hint": {"type": "string", "minLength": 1, "maxLength": 220}, "explanation": {"type": "string", "minLength": 1, "maxLength": 400}, "evidence": {"$ref": "#/$defs/Evidence"}}, "required": ["id", "passage_id", "phase", "skill", "difficulty", "question", "options", "correct_option_id", "hint", "explanation", "evidence"], "additionalProperties": false},
    "Pack": {"type": "object", "properties": {"schema_version": {"const": 1}, "engine_version": {"const": 1}, "pack_id": {"$ref": "#/$defs/Id"}, "pack_version": {"type": "integer", "minimum": 1, "maximum": 9007199254740991}, "language": {"enum": ["ru", "kk"]}, "grade_band": {"const": "7-9"}, "skills": {"const": ["locate_information", "main_idea", "inference"]}, "diagnostic_task_ids": {"type": "array", "items": {"$ref": "#/$defs/Id"}, "minItems": 3, "maxItems": 3, "uniqueItems": true}, "passages": {"type": "array", "items": {"$ref": "#/$defs/Passage"}, "minItems": 1, "maxItems": 50}, "tasks": {"type": "array", "items": {"$ref": "#/$defs/Task"}, "minItems": 4, "maxItems": 50}}, "required": ["schema_version", "engine_version", "pack_id", "pack_version", "language", "grade_band", "skills", "diagnostic_task_ids", "passages", "tasks"], "additionalProperties": false},
    "GuestRequest": {"type": "object", "properties": {"pack_id": {"$ref": "#/$defs/Id"}, "pack_version": {"type": "integer", "minimum": 1, "maximum": 9007199254740991}}, "required": ["pack_id", "pack_version"], "additionalProperties": false},
    "Guest": {"type": "object", "properties": {"guest_id": {"$ref": "#/$defs/Uuid"}, "access_token": {"type": "string", "minLength": 1, "maxLength": 256}, "expires_at": {"type": "string", "format": "date-time"}}, "required": ["guest_id", "access_token", "expires_at"], "additionalProperties": false},
    "Attempt": {"type": "object", "properties": {"attempt_id": {"$ref": "#/$defs/Uuid"}, "sequence": {"type": "integer", "minimum": 1, "maximum": 9007199254740991}, "pack_id": {"$ref": "#/$defs/Id"}, "pack_version": {"type": "integer", "minimum": 1, "maximum": 9007199254740991}, "task_id": {"$ref": "#/$defs/Id"}, "selected_option_id": {"$ref": "#/$defs/Id"}, "hint_used": {"type": "boolean"}}, "required": ["attempt_id", "sequence", "pack_id", "pack_version", "task_id", "selected_option_id", "hint_used"], "additionalProperties": false},
    "SyncRequest": {"type": "object", "properties": {"events": {"type": "array", "items": {"$ref": "#/$defs/Attempt"}, "minItems": 1, "maxItems": 25}}, "required": ["events"], "additionalProperties": false},
    "SyncReceipt": {"type": "object", "properties": {"acknowledgements": {"type": "array", "items": {"type": "object", "properties": {"attempt_id": {"$ref": "#/$defs/Uuid"}, "status": {"enum": ["accepted", "duplicate"]}}, "required": ["attempt_id", "status"], "additionalProperties": false}, "minItems": 1, "maxItems": 25}, "last_sequence": {"type": "integer", "minimum": 1, "maximum": 9007199254740991}}, "required": ["acknowledgements", "last_sequence"], "additionalProperties": false},
    "ConflictDetails": {"type": "object", "properties": {"reason": {"enum": ["sequence_gap", "attempt_id_reused", "sequence_reused", "pack_mismatch", "unexpected_task"]}, "event_index": {"type": "integer", "minimum": 0, "maximum": 24}, "expected_sequence": {"type": "integer", "minimum": 1, "maximum": 9007199254740991}}, "required": ["reason", "event_index", "expected_sequence"], "additionalProperties": false},
    "ApiError": {"type": "object", "properties": {"error": {"oneOf": [{"type": "object", "properties": {"code": {"const": "sync_conflict"}, "details": {"$ref": "#/$defs/ConflictDetails"}}, "required": ["code", "details"], "additionalProperties": false}, {"type": "object", "properties": {"code": {"enum": ["pack_unavailable", "validation_error", "temporarily_unavailable", "rate_limited", "guest_unauthorized", "payload_too_large"]}}, "required": ["code"], "additionalProperties": false}]}}, "required": ["error"], "additionalProperties": false},
    "AIDraft": {"type": "object", "properties": {"draft_schema_version": {"const": 1}, "passage": {"type": "object", "properties": {"title": {"type": "string", "minLength": 1, "maxLength": 150}, "text": {"type": "string", "minLength": 1, "maxLength": 1800}, "source_id": {"$ref": "#/$defs/Id"}}, "required": ["title", "text", "source_id"], "additionalProperties": false}, "question": {"type": "string", "minLength": 1, "maxLength": 240}, "options": {"type": "array", "items": {"type": "object", "properties": {"id": {"enum": ["o-a", "o-b", "o-c", "o-d"]}, "text": {"type": "string", "minLength": 1, "maxLength": 160}}, "required": ["id", "text"], "additionalProperties": false}, "minItems": 4, "maxItems": 4}, "correct_option_id": {"enum": ["o-a", "o-b", "o-c", "o-d"]}, "hint": {"type": "string", "minLength": 1, "maxLength": 220}, "explanation": {"type": "string", "minLength": 1, "maxLength": 400}, "skill": {"$ref": "#/$defs/Skill"}, "difficulty": {"type": "integer", "minimum": 1, "maximum": 3}, "grade": {"type": "integer", "minimum": 7, "maximum": 9}, "language": {"enum": ["ru", "kk"]}, "evidence": {"$ref": "#/$defs/Evidence"}}, "required": ["draft_schema_version", "passage", "question", "options", "correct_option_id", "hint", "explanation", "skill", "difficulty", "grade", "language", "evidence"], "additionalProperties": false}
  }
}
```

## Mock pack, минимальный полный пример

Синтетические задания показывают транспорт и один путь адаптации. Итоговый seed содержит вычитанные тексты, практику по всем навыкам и подтверждённое AI-происхождение. В fixture все опубликованные поля присутствуют, включая ответы, подсказки и доказательные цитаты.

```json
{
  "schema_version": 1,
  "engine_version": 1,
  "pack_id": "reading-ru-demo",
  "pack_version": 1,
  "language": "ru",
  "grade_band": "7-9",
  "skills": [
    "locate_information",
    "main_idea",
    "inference"
  ],
  "diagnostic_task_ids": [
    "d-01",
    "d-02",
    "d-03"
  ],
  "passages": [
    {
      "id": "text-01",
      "title": "Обмен книгами",
      "text": "В среду библиотека принимает книги для выставки. В четверг проходит обмен книгами. К обмену допускаются книги с целой обложкой. В пятницу библиотека выдаёт книги в обычном режиме.",
      "source": {
        "kind": "original",
        "reference": "OqyAI"
      }
    }
  ],
  "tasks": [
    {
      "id": "d-01",
      "passage_id": "text-01",
      "phase": "diagnostic",
      "skill": "locate_information",
      "difficulty": 2,
      "question": "В какой день можно обменять свою книгу с целой обложкой?",
      "options": [
        {
          "id": "o-a",
          "text": "В среду"
        },
        {
          "id": "o-b",
          "text": "В четверг"
        },
        {
          "id": "o-c",
          "text": "В пятницу"
        },
        {
          "id": "o-d",
          "text": "В среду и пятницу"
        }
      ],
      "correct_option_id": "o-b",
      "hint": "Найди день обмена и условие к обложке.",
      "explanation": "Обмен проходит в четверг, и книга с целой обложкой допускается к обмену.",
      "evidence": {
        "quote": "В четверг проходит обмен книгами. К обмену допускаются книги с целой обложкой."
      }
    },
    {
      "id": "d-02",
      "passage_id": "text-01",
      "phase": "diagnostic",
      "skill": "main_idea",
      "difficulty": 2,
      "question": "Для чего написано это объявление?",
      "options": [
        {
          "id": "o-a",
          "text": "Сообщить о работе библиотеки в разные дни"
        },
        {
          "id": "o-b",
          "text": "Выбрать победителя выставки"
        },
        {
          "id": "o-c",
          "text": "Объяснить, как чинить книги"
        },
        {
          "id": "o-d",
          "text": "Запретить брать книги домой"
        }
      ],
      "correct_option_id": "o-a",
      "hint": "Сравни, что происходит в три названных дня.",
      "explanation": "Объявление перечисляет разные события в библиотеке.",
      "evidence": {
        "quote": "В среду библиотека принимает книги для выставки. В четверг проходит обмен книгами. К обмену допускаются книги с целой обложкой. В пятницу библиотека выдаёт книги в обычном режиме."
      }
    },
    {
      "id": "d-03",
      "passage_id": "text-01",
      "phase": "diagnostic",
      "skill": "inference",
      "difficulty": 2,
      "question": "Можно ли в четверг обменять книгу с повреждённой обложкой?",
      "options": [
        {
          "id": "o-a",
          "text": "Да, если прийти с утра"
        },
        {
          "id": "o-b",
          "text": "Да, если книга новая"
        },
        {
          "id": "o-c",
          "text": "Нет, обложка должна быть целой"
        },
        {
          "id": "o-d",
          "text": "Нет, в четверг библиотека закрыта"
        }
      ],
      "correct_option_id": "o-c",
      "hint": "Найди условие допуска книги к обмену.",
      "explanation": "Для обмена нужна целая обложка.",
      "evidence": {
        "quote": "В четверг проходит обмен книгами. К обмену допускаются книги с целой обложкой."
      }
    },
    {
      "id": "p-li-01",
      "passage_id": "text-01",
      "phase": "practice",
      "skill": "locate_information",
      "difficulty": 2,
      "question": "Когда можно принести книгу на выставку, а когда — обменять?",
      "options": [
        {
          "id": "o-a",
          "text": "В среду на выставку, в четверг на обмен"
        },
        {
          "id": "o-b",
          "text": "В четверг на выставку, в среду на обмен"
        },
        {
          "id": "o-c",
          "text": "Только в пятницу"
        },
        {
          "id": "o-d",
          "text": "Оба события в четверг"
        }
      ],
      "correct_option_id": "o-a",
      "hint": "Найди глаголы рядом со средой и четвергом.",
      "explanation": "Приём для выставки в среду, обмен в четверг.",
      "evidence": {
        "quote": "В среду библиотека принимает книги для выставки. В четверг проходит обмен книгами."
      }
    },
    {
      "id": "p-li-02",
      "passage_id": "text-01",
      "phase": "practice",
      "skill": "locate_information",
      "difficulty": 2,
      "question": "Какая пара фактов верна?",
      "options": [
        {
          "id": "o-a",
          "text": "В четверг нужен читательский билет, в пятницу выходной"
        },
        {
          "id": "o-b",
          "text": "В среду открывается обмен, в четверг выдача"
        },
        {
          "id": "o-c",
          "text": "В четверг нужна целая обложка, в пятницу выдача обычная"
        },
        {
          "id": "o-d",
          "text": "В пятницу выставка и обмен"
        }
      ],
      "correct_option_id": "o-c",
      "hint": "Сопоставь правило обмена с информацией о пятнице.",
      "explanation": "Для обмена нужна целая обложка. В пятницу выдача обычная.",
      "evidence": {
        "quote": "К обмену допускаются книги с целой обложкой. В пятницу библиотека выдаёт книги в обычном режиме."
      }
    },
    {
      "id": "p-li-03",
      "passage_id": "text-01",
      "phase": "practice",
      "skill": "locate_information",
      "difficulty": 3,
      "question": "Ученик хочет принести книгу на выставку, обменять другую с целой обложкой и взять книгу домой в обычном режиме. Какой порядок соответствует объявлению?",
      "options": [
        {
          "id": "o-a",
          "text": "Выставка в четверг, обмен в среду, выдача в пятницу"
        },
        {
          "id": "o-b",
          "text": "Выставка в среду, обмен любой книги в четверг, выдача в пятницу"
        },
        {
          "id": "o-c",
          "text": "Все три действия в пятницу"
        },
        {
          "id": "o-d",
          "text": "Выставка в среду, обмен книги с целой обложкой в четверг, выдача в пятницу"
        }
      ],
      "correct_option_id": "o-d",
      "hint": "Сопоставь три действия с днями и проверь условие обмена.",
      "explanation": "В среду принимают книги для выставки, в четверг проходит обмен книг с целой обложкой, в пятницу работает обычная выдача.",
      "evidence": {
        "quote": "В среду библиотека принимает книги для выставки. В четверг проходит обмен книгами. К обмену допускаются книги с целой обложкой. В пятницу библиотека выдаёт книги в обычном режиме."
      }
    }
  ]
}
```

## Golden fixture и сценарии mock API

Для входа обоих движков используется пакет выше и события ниже. Для сценария sync c потерей ACK используем отдельный запрос с `hint_used: true` на втором шаге из основного плана, поэтому оценка в сценариях различается.

```json
{
  "events": [
    {
      "attempt_id": "a0983861-c987-4207-a8fd-637347ef1231",
      "sequence": 1,
      "pack_id": "reading-ru-demo",
      "pack_version": 1,
      "task_id": "d-01",
      "selected_option_id": "o-b",
      "hint_used": false
    },
    {
      "attempt_id": "9f782dad-2d64-4dbd-a4fa-2d780386fce2",
      "sequence": 2,
      "pack_id": "reading-ru-demo",
      "pack_version": 1,
      "task_id": "d-02",
      "selected_option_id": "o-a",
      "hint_used": false
    },
    {
      "attempt_id": "67876b21-eabd-473a-8fe1-db62fbc22fee",
      "sequence": 3,
      "pack_id": "reading-ru-demo",
      "pack_version": 1,
      "task_id": "d-03",
      "selected_option_id": "o-c",
      "hint_used": false
    },
    {
      "attempt_id": "5c15c717-e3d0-4e97-b9df-000000000004",
      "sequence": 4,
      "pack_id": "reading-ru-demo",
      "pack_version": 1,
      "task_id": "p-li-01",
      "selected_option_id": "o-a",
      "hint_used": false
    },
    {
      "attempt_id": "5c15c717-e3d0-4e97-b9df-000000000005",
      "sequence": 5,
      "pack_id": "reading-ru-demo",
      "pack_version": 1,
      "task_id": "p-li-02",
      "selected_option_id": "o-c",
      "hint_used": false
    },
    {
      "attempt_id": "5c15c717-e3d0-4e97-b9df-000000000006",
      "sequence": 6,
      "pack_id": "reading-ru-demo",
      "pack_version": 1,
      "task_id": "p-li-03",
      "selected_option_id": "o-d",
      "hint_used": true
    }
  ]
}
```

Ожидаемая проекция для каждого принятого события. `skills` содержит числовые поля состояния в порядке `columns`. Решённые задания на шаге `sequence` — ID из префикса событий длиной `sequence`. В этом прогоне все ответы верны.

```json
{
  "skill_order": ["locate_information", "main_idea", "inference"],
  "columns": ["e", "n", "level", "correct_streak", "incorrect_streak"],
  "steps": [
    {"sequence": 0, "skills": [[0,0,2,0,0],[0,0,2,0,0],[0,0,2,0,0]], "next_task_id": "d-01"},
    {"sequence": 1, "skills": [[2,1,2,0,0],[0,0,2,0,0],[0,0,2,0,0]], "next_task_id": "d-02"},
    {"sequence": 2, "skills": [[2,1,2,0,0],[2,1,2,0,0],[0,0,2,0,0]], "next_task_id": "d-03"},
    {"sequence": 3, "skills": [[2,1,2,0,0],[2,1,2,0,0],[2,1,2,0,0]], "next_task_id": "p-li-01"},
    {"sequence": 4, "skills": [[4,2,2,1,0],[2,1,2,0,0],[2,1,2,0,0]], "next_task_id": "p-li-02"},
    {"sequence": 5, "skills": [[6,3,3,0,0],[2,1,2,0,0],[2,1,2,0,0]], "next_task_id": "p-li-03"},
    {"sequence": 6, "skills": [[7,4,3,0,0],[2,1,2,0,0],[2,1,2,0,0]], "next_task_id": null}
  ]
}
```

| Сценарий | Начальные условия и запрос | Ответ и ожидаемое состояние |
|---|---|---|
| Начальный пакет и гость | Чистый профиль. GET `?language=ru`, POST guest с ID и версией пакета | 200 с этим пакетом и 201 из примера плана. UI подтверждает сохранение и показывает `d-01`. |
| Успешный sync | Новый гость, отправить события 1 и 2 из любого сценария | 200, оба `accepted`, `last_sequence=2`. |
| ACK потерян | Сервер принял 1 и 2, клиент сохранил их как pending. Повторить 1 и 2 с новым 3 | 200, `duplicate`, `duplicate`, `accepted`, `last_sequence=3`. В очереди после ACK 0, сервер хранит 3 попытки. |
| Пропуск | Сервер принял 1 и 2, первым отправить 4 | 409 `sequence_gap`, `event_index=0`, `expected_sequence=3`. Партия остаётся в очереди. Сохранённый журнал позволяет отправить 3, затем 4. |
| Откат при пропуске | Сервер принял 1 и 2. Отправить 3 и 5 | 409 `sequence_gap`, `event_index=1`, `expected_sequence=3`. На сервере остаются только 1 и 2. Следующая партия из журнала начинается с 3. |
| Коллизия | Отправить синхронизированное событие 1 с тем же UUID и изменённым `hint_used` | 409 `attempt_id_reused`, прогресс прежний, клиент сохраняет очередь. |
| Неполный ACK | Отправлены 1 и 2, 200 подтверждает только 1 | Клиент оставляет оба события в очереди и повторяет с прежними полями. |
| Истёкший гость | Валидный запрос с истёкшим токеном | 401 `guest_unauthorized`. Урок остаётся локально, очередь сохранена, синхронизация остановлена. |
| Обрыв или временный отказ | Отключить сеть либо вернуть 503 `temporarily_unavailable` | Попытки остаются pending. Повтор использует те же ID и поля. |
| Казахский пакет ещё закрыт | GET `?language=kk` в релизе RU | 404 `pack_unavailable`. В одноязычной сборке открывается RU без экрана выбора. |

В Foundation владельцы переносят согласованные JSON-блоки в `contracts/`, добавляют минимальные варианты на понижение, исчерпание и соседний уровень и подключают один набор файлов к Pytest, Vitest и mock transport. Формат и примеры меняются общим PR.
