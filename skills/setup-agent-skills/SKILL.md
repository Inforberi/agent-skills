---
name: setup-agent-skills
description: Настрой или обнови Agent Skills под любой клиент. Определи среду, стек и установи одобренные профили по ревизиям.
---

# Настройка Agent Skills

1. Из корня проекта прочитай действующие инструкции и запусти [detect-client](scripts/detect-client.mjs) (`--write` сохраняет `.agent/client.json` и `.agent/models.json`) и [detect-stack](scripts/detect-stack.mjs) (`--write` сохраняет `.agent/stack.json`). При `modelsWarning` и поддержке выбора модели предложи пользователю более дешёвые подтверждённые модели для `executor` и `scout` и сохрани через `--models`. Без Node.js проверь манифесты вручную.
2. Инициализируй `skills.lock` по [инструкции установки](references/installation.md). Подбери профили по [маршрутизации](../deliver-feature/references/project-routing.md) через `skill-lock.mjs route --query`. Недостающие профили ищи через `skill-lock.mjs find` и [поиск и одобрение](references/discovery.md). Для разработки ставь `setup-agent-skills`, `deliver-feature`, `execute-task`, `scout`, `code-review` и `ponytail`.
3. [Закрепи или обнови ревизию](references/revision.md). Установи и проверь скиллы через `skill-lock.mjs install` и `doctor --agent <client>`.
4. При общей настройке или обновлении проверь [правила клиента](references/client-delegation.md) и [запиши общий блок](references/apply-rules.md) командой `install-project-rules.mjs --client <client>`.
5. Если установка понадобилась в текущей задаче, прочитай установленный `SKILL.md` и продолжи. В итоге назови клиент, скиллы, ревизию и файл инструкций.
