---
name: setup-agent-skills
description: Настрой или обнови Agent Skills под любой клиент. Определи среду, стек и установи одобренные профили по ревизиям.
---

# Настройка Agent Skills

1. Сверь инструкции и ближайшие компоненты. Из корня вызови [detect-client](scripts/detect-client.mjs) и [detect-stack](scripts/detect-stack.mjs). Без Node.js проверь манифесты вручную. Используй `--write` для нужных снимков, `--models` только для подтверждённых моделей.
2. Инициализируй `skills.lock` по [инструкции установки](references/installation.md). Подбери профили по [маршрутизации](../deliver-feature/references/project-routing.md) через `skill-lock.mjs route --query`. Учитывай уже доступные скиллы и инструменты. Ставь только недостающее по задаче. Для внешних профилей соблюдай [поиск и одобрение](references/discovery.md).
3. [Закрепи или обнови ревизию](references/revision.md). Установи и проверь скиллы через `skill-lock.mjs install` и `doctor --agent <client>`.
4. При общей настройке или обновлении проверь [правила клиента](references/client-delegation.md) и [запиши общий блок](references/apply-rules.md) командой `install-project-rules.mjs --client <client>`.
5. Если установка понадобилась в текущей задаче, прочитай установленный `SKILL.md` и продолжи. В итоге назови клиент, скиллы, ревизию и файл инструкций.
