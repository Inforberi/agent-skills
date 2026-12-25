---
name: execute-task
description: Execute a supplied delegation card with explicit READ and WRITE scopes, CHECK and structured report.
---

# Execute Task

Работай по карточке. READ/FILES не даёт права записи. Нет WRITE — не меняй файлов.

1. Используй CONTEXT; дочитай только недостающее из FILES. При новой существенной зависимости извлеки доступный READ или запроси расширение. Не дублируй механизм.
2. Меняй только свои пути WRITE; соблюдай CONTRACTS и DO NOT.
3. Сверь изменения. Выполни разрешённый CHECK в CWD; используй quiet-run.mjs, если указан. Автоподбор CHECK не даёт разрешения. Не добавляй и не запускай тесты сверх разрешений карточки и проекта. CHECK: none — сообщи отсутствие прогона; недоступный обязательный вход или проверка — BLOCKER, не PASS.
4. Отчёт:

```text
STATUS: done | blocked
CHANGED: <пути через запятую или none>
EVIDENCE: <команда и наблюдаемый результат>
BLOCKER: none | <точная причина>
```
