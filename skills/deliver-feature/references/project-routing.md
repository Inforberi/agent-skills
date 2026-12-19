# Маршрутизация по проекту

Начни рядом с изменением. Для неизвестной области используй [сводку](../../setup-agent-skills/scripts/detect-stack.mjs). Передай context.changedKeys через --changed-key.

Вызови `skill-lock.mjs route --query "<запрос>" --detail --changed-key КЛЮЧ ... КЛЮЧИ`, передай `--loaded ИМЯ` для уже подключённых. Бери до двух профилей стека и одного задачи. В `integrations` проверь доступность навыка и инструмента. Выбери один подходящий.

| Признак задачи | Профиль |
| --- | --- |
| Выполнение карточки исполнителем | `execute-task` |
| Поиск мест только на чтение | `scout` |
| Независимое ревью изменений | `code-review` |
| Допрос по плану или решению до согласия | `grilling` |
| Реализация по макету или скриншоту | `build-from-design` |
| Замеры или правка кадра в OpenPencil | `openpencil-workflow` |
| Новый экран без согласованного направления | `design-from-brief` |
| Поведение, мелкие правки или UX-тексты | `product-ui` |
| Общая тема, токены или компоненты | `design-system` |
| Генерация или подготовка изображений | `visual-assets` |
| Жесты, анимация или мобильный браузер | `apple-design` или `mobile-native` |

`task:build-from-design` (перенос макета) и `task:mockup` (полный редизайн или визуальное ревью) подключают [Unslop](../../setup-agent-skills/references/mockup-review.md). Для мелких визуальных правок достаточно `product-ui`.

Если подходящего скилла нет, открой `suggestedFinds` и выполни [поиск и одобрение](../../setup-agent-skills/references/discovery.md). До установки используй [проверки риска](../../setup-agent-skills/references/change-risks.md) и документацию версии проекта.
