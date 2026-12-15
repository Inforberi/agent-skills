# Маршрутизация по проекту

Начни с запроса и ближайшего кода. Если область неизвестна, запусти [сводку модуля](../../setup-agent-skills/scripts/detect-stack.mjs). Передай только ключи затронутых компонентов и рисков (`context.changedKeys` подсказывает изменения).

Вызови `skill-lock.mjs route --query "<запрос>" --detail КЛЮЧИ`, передай `--loaded ИМЯ` для уже подключённых. Загружай до двух профилей стека и одного профиля задачи, если не запрошено больше.

| Признак задачи | Профиль |
| --- | --- |
| Выполнение карточки исполнителем | `execute-task` |
| Поиск мест только на чтение | `scout` |
| Реализация по макету или скриншоту | `build-from-design` |
| Замеры или правка кадра в OpenPencil | `openpencil-workflow` |
| Новый экран без согласованного направления | `design-from-brief` |
| Поведение или UX-тексты | `product-ui` |
| Общая тема, токены или компоненты | `design-system` |
| Жесты, анимация или мобильный браузер | `apple-design` или `mobile-native` |

Для переноса макета передай `task:build-from-design`, для ревью макета — `task:mockup` (оба подключают [Unslop](../../setup-agent-skills/references/mockup-review.md)).

Если подходящего скилла нет, открой `suggestedFinds` и выполни [поиск и одобрение](../../setup-agent-skills/references/discovery.md). До установки используй [проверки риска](../../setup-agent-skills/references/change-risks.md) и документацию версии проекта.
