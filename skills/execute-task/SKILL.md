---
name: execute-task
description: Execute a supplied delegation card with explicit READ and WRITE scopes, CHECK and structured report.
---

# Execute Task

Работай по карточке. READ/FILES не даёт права записи. Нет WRITE — не меняй файлов.

1. Используй CONTEXT; дочитай только недостающее из FILES. При новой существенной зависимости извлеки доступный READ или запроси расширение. Не дублируй механизм.
2. Меняй только свои пути WRITE; соблюдай CONTRACTS и DO NOT.
3. Выполни CHECK в CWD; используй quiet-run.mjs, если указан. Сверь изменения. Недоступный обязательный вход или проверка — BLOCKER, не PASS.
4. Отчёт:

```text
STATUS: done | blocked
CHANGED: <пути через запятую или none>
EVIDENCE: <команда и наблюдаемый результат>
BLOCKER: none | <точная причина>
```
