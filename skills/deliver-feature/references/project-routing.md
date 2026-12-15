# Маршрутизация по проекту

Начни с запроса и ближайшего кода. Если область неизвестна, запусти [сводку модуля](../../setup-agent-skills/scripts/detect-stack.mjs). Передай ключи стека и отдельно `--changed-key` для `context.changedKeys`, чтобы приоритизировать затронутую область.

Вызови `skill-lock.mjs route --query "<запрос>" --detail --changed-key КЛЮЧ ... КЛЮЧИ`, передай `--loaded ИМЯ` для уже подключённых. Загружай до двух профилей стека и одного профиля задачи (отложенные возвращаются в `deferredSkills` и не попадают в `suggestedFinds`).

| Признак задачи | Профиль |
| --- | --- |
| Выполнение карточки исполнителем | `execute-task` |
| Поиск мест только на чтение | `scout` |
| Независимое ревью изменений | `code-review` |
| Реализация по макету или скриншоту | `build-from-design` |
| Замеры или правка кадра в OpenPencil | `openpencil-workflow` |
| Новый экран без согласованного направления | `design-from-brief` |
| Поведение, мелкие правки или UX-тексты | `product-ui` |
| Общая тема, токены или компоненты | `design-system` |
| Жесты, анимация или мобильный браузер | `apple-design` или `mobile-native` |

`task:build-from-design` (перенос макета) и `task:mockup` (полный редизайн или визуальное ревью) подключают [Unslop](../../setup-agent-skills/references/mockup-review.md). Для мелких визуальных правок достаточно `product-ui`.

Если подходящего скилла нет, открой `suggestedFinds` и выполни [поиск и одобрение](../../setup-agent-skills/references/discovery.md). До установки используй [проверки риска](../../setup-agent-skills/references/change-risks.md) и документацию версии проекта.
