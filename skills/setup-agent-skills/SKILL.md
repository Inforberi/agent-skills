---
name: setup-agent-skills
description: Настрой или обнови Agent Skills под клиент; установи только выбранные профили по закреплённой ревизии.
---

# Настройка Agent Skills

1. Для выбора без установки: [skill-lock.mjs](scripts/skill-lock.mjs) `route --task "<запрос>" --detail`. Git и проектный lock не нужны. Читает lock из текущего каталога, внутри Git — ближайший до корня репозитория; иначе использует seed. Ничего не пишет. Короткое «исправь это» зависит от переписки: задай по смыслу `--intent code|direct|general|design|image|3d|research|document|writing|ui-copy`. direct: нет профиля, не оценка сложности. Проверь инструменты.
2. Только для программной задачи изучи ближайший код; при необходимости используй [detect-stack](scripts/detect-stack.mjs). Передай затронутые ключи через `--changed-key`, уже загруженные навыки через `--loaded`. `route --query` требует lock. Включённый session hook определяет стек независимо от задачи. При неизвестном API: [проверка версии](references/api-evidence.md).
3. Для настройки проекта определи [клиент](scripts/detect-client.mjs). Следуй [установке](references/installation.md) и [закреплению ревизии](references/revision.md). Ставь только недостающие профили, для внешних соблюдай [одобрение](references/discovery.md). Проверь `doctor --agent <client>`.
4. При общей настройке проверь [режим клиента](references/client-delegation.md) и [запиши правила](references/apply-rules.md). Назови установленные профили, ревизию и что подтверждено.
