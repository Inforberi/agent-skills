---
name: setup-agent-skills
description: Set up or update selected Agent Skills at a pinned revision.
---

# Настройка Agent Skills

1. Локальная правка: пропусти настройку и роутер. Если подходит нативный или известный профиль, используй его. При неясном выборе можно разово вызвать [skill-lock.mjs](scripts/skill-lock.mjs) `route --task "<запрос>" --detail` как подсказку, без чтения каталога и скрипта. Только чтение: ближайший lock в Git, вне Git локальный, иначе seed. Для «исправь это» учти переписку: `--intent code|direct|general|design|image|3d|research|document|writing|ui-copy`. Различай direct_confirmed, unknown_or_abstain и profile. Unknown: уточни только существенный пробел, не загружай соседний профиль. Сверь инструменты.
2. Стек кода неясен? Используй [detect-stack](scripts/detect-stack.mjs). Передай затронутые ключи через `--changed-key`, уже загруженные навыки через `--loaded`. `route --query` требует lock. Session hook при включении определяет стек независимо от задачи. При неизвестном API: [проверка версии](references/api-evidence.md).
3. При настройке определи [клиент](scripts/detect-client.mjs). Следуй [установке](references/installation.md) и [закреплению ревизии](references/revision.md). Ставь только недостающие профили, для внешних соблюдай [одобрение](references/discovery.md). Проверь `doctor --agent <client>`.
4. Проверь [режим клиента](references/client-delegation.md) и [запиши правила](references/apply-rules.md). Назови профили, ревизию, результат проверки.
