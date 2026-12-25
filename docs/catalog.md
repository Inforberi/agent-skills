# Каталог

Общие правила — в [управляемом блоке](../skills/setup-agent-skills/references/project-rules.md). Детектор выдаёт ключи стека. Установщик сопоставляет их с одобренными записями в [skills.lock](../skills.lock).

Для сложной реализации используйте [правила композиции](../skills/deliver-feature/references/architecture.md) и при необходимости [поиск существующих возможностей](../skills/deliver-feature/references/capabilities.md). Без профиля опирайтесь на версии, инструменты и проверки самого модуля.

## Основной набор

| Скиллы | Источник |
| --- | --- |
| `setup-agent-skills` | [Подбор и установка скиллов под клиент и стек](../skills/setup-agent-skills/SKILL.md). |
| `deliver-feature`, `execute-task`, `scout`, `code-review`, `design-from-brief`, `build-from-design`, `design-system`, `product-ui` | Этот репозиторий. |
| `ponytail` | [DietrichGebert/ponytail](https://github.com/DietrichGebert/ponytail/tree/96608e078b2d5ea607c5c3b8b5a54d1c1fba6846/skills/ponytail), версия 5.3.3, коммит `96608e078b2d5ea607c5c3b8b5a54d1c1fba6846`. Локальная адаптация ограничивает активацию явным запросом на задачу, уточняет поддерживаемость и регрессионные проверки по риску. [Лицензия MIT](../skills/ponytail/LICENSE) |
| `grilling` | [mattpocock/skills](https://github.com/mattpocock/skills/tree/349eb107553f051004ac8fb48323ba4e0e804193/skills/productivity/grilling), коммит `349eb107553f051004ac8fb48323ba4e0e804193`: `grilling` и сжатый `domain-modeling` (глоссарий, ADR). Адаптация: русский язык, факты ищет агент без обязательного субагента, итог решений пишется в `.agent/task-state.md`. [Лицензия MIT](../skills/grilling/LICENSE) |

Для переключателей режима и хуков см. [официальную установку Ponytail](https://github.com/DietrichGebert/ponytail/blob/main/INSTALL.md). Если плагин уже установлен, выбирайте его версию при работе в этом агенте.

Для полного списка поставляемых навыков используйте [справочник](reference.md); для простого запроса он не нужен.

## Задачи вне кода

Выбор зависит от запрошенного результата, а не от технологии соседних файлов. Установленный профиль — это инструкция, не доступ к инструменту. Не подключайте новый сервис ради простого запроса.

| Профиль | Когда читать | Пример доказательства |
| --- | --- | --- |
| [solve-task](../skills/solve-task/SKILL.md) | Неясный или составной результат без готового специализированного процесса. | Согласованный артефакт, жёсткие ограничения и критерий приёмки. |
| [visual-assets](../skills/visual-assets/SKILL.md) | Создание изображения или локальная правка исходника. | Для строгого сохранения области — сравнение защищённых пикселей в общих координатах; впечатление от картинки этого не заменяет. |
| [geometry-3d](../skills/geometry-3d/SKILL.md) | Размеры, модель, экспорт или интерактивный просмотр. | Измерения из экспорта и, когда важен внешний вид, отдельно проверенный вид в рендерере. |
| [research-evidence](../skills/research-evidence/SKILL.md) | Подтверждение фактов, в том числе правовой вопрос. | Первоисточник подтверждает конкретное утверждение; отмечены дата, область применимости и неизвестное. |
| [professional-writing](../skills/professional-writing/SKILL.md) | Статья, письмо, отчёт, редактура и документация. | Сохранены факты, требования жанра, голос автора и полезность текста; нет шаблонного наполнения. |
| [document-data](../skills/document-data/SKILL.md) | Подготовка документа или преобразование таблицы. | Повторное открытие результата, сверка нужных полей, итогов и, когда важна верстка, страницы. |

## Дизайн и проверка

| Скилл | Когда подключать | Где взять |
| --- | --- | --- |
| `visual-assets` | [Подготовка графики](../skills/visual-assets/SKILL.md), генерация и правки через доступный imagegen. | Инструмент клиента или существующие ассеты. |
| `figma-generate-design`, `figma-generate-library`, `figma-add-prototyping`, `figma-code-connect` | Создание экрана, библиотеки, прототипа или связи с кодом. | Установленная интеграция Figma. |
| `improve-animations` | Полировка движения с учётом reduced motion. | Установленный навык клиента. |
| `apple-design` | Жесты, панели, пространственная обратная связь и прерываемое движение. | Используйте установленный скилл, если он есть в агенте. Для платформенных паттернов см. [Apple Human Interface Guidelines](https://developer.apple.com/design/human-interface-guidelines/). |
| `mobile-native` | Сенсорный ввод, прокрутка, viewport и клавиатура мобильного браузера. | Используйте установленный скилл, если он есть в агенте. |
| `impeccable` | Точечная критика и полировка. Согласуйте его требования к контекстным документам с действующим дизайн-контрактом. | [pbakaus/impeccable](https://github.com/pbakaus/impeccable). |
| `frontend-design` | Альтернатива для визуального направления и композиции нового экрана. Проверьте согласованность с системой проекта. | [anthropics/skills](https://github.com/anthropics/skills/tree/main/skills/frontend-design). |
| `unslop` | Кандидат при переносе макета, редизайне или ревью кадра. Подбор не означает установку: внешний источник требует явного согласия по имени. Playwright нужен для снимков живого сайта и видео. | [Дамир Соколовский, CC BY 4.0](https://github.com/heydamir/unslop/tree/620163eedb3529d9cd23a3994ed8d287d06f760d) · [Маршрут по макету](../skills/setup-agent-skills/references/mockup-review.md) |
| `web-design-guidelines` | Целевое ревью доступности и реализации интерфейса. | [vercel-labs/agent-skills](https://github.com/vercel-labs/agent-skills/tree/main/skills/web-design-guidelines). |
| `playwright-cli` | Интерактивные браузерные сценарии и скриншоты по разрешению пользователя, когда проверок проекта недостаточно. | [microsoft/playwright-cli](https://github.com/microsoft/playwright-cli#installation). Скиллу требуется соответствующая CLI. |
| `openpencil-workflow` | Замеры кадра и сверка дизайна через локальный OpenPencil MCP. Подключайте для задач в OpenPencil. | [Профиль этого набора](../skills/openpencil-workflow/SKILL.md). Для справки по инструментам доступен [официальный скилл `open-pencil`](https://github.com/open-pencil/open-pencil/tree/master/skills/open-pencil). |
| `figma-design-to-code` | Получение точного контекста и сопоставлений для реализации по Figma. | Используйте установленную интеграцию Figma и её штатный процесс. |

Выбирайте один профиль визуального направления или критики для конкретного вопроса. Включайте новый профиль в проектный lock после проверки совместимости и одобрения источника. [Поиск и одобрение](../skills/setup-agent-skills/references/discovery.md)

Для референсов используйте веб-поиск или доступный Mobbin MCP. Начинайте поиск компонентов с исходников, дополняйте его Storybook или Code Connect, если они уже есть в проекте. [Mobbin MCP](https://mobbin.com/mcp) · [Storybook MCP](https://storybook.js.org/docs/ai/reference/mcp-server) · [Figma Code Connect](https://developers.figma.com/docs/figma-mcp-server/code-connect-integration/)

## Профили стека

Из корня проекта вызовите установленный скрипт. Путь к модулю можно опустить.

```sh
node "/path/to/setup-agent-skills/scripts/detect-stack.mjs" apps/web
```

`--json` выводит манифесты, установленные версии там, где они читаются из пакетов, архитектуру, области риска и ключи. `--write` сохраняет результат в `.agent/stack.json`, `--check-tools` сообщает о CLI в PATH. MCP из манифеста считайте настроенными. Фактическую доступность сверяйте в текущем клиенте. Команды в сводке сверяйте с инструкциями проекта.

| Ключ | Профиль набора |
| --- | --- |
| `lang:1c` | [onec-development](../skills/onec-development/SKILL.md): код BSL и метаданные 1С; не вопросы учёта сами по себе. |
| `lang:go` | [go-backend](../skills/go-backend/SKILL.md) |
| `framework:nextjs` | [nextjs](../skills/nextjs/SKILL.md) |
| `framework:sveltekit` | [sveltekit](../skills/sveltekit/SKILL.md) |
| `db:postgresql` | [postgresql](../skills/postgresql/SKILL.md) |
| `concern:ui` | [product-ui](../skills/product-ui/SKILL.md) |

Для React и Next.js рассмотрите vercel-react-best-practices. Для сложного API компонентов есть vercel-composition-patterns. Для незнакомого API сверяйте версию и Context7. В route --detail поле integrations содержит кандидатов, их доступность и разрешения сверяйте в клиенте. Для Nuxt, Vue, React Native, Flutter, TypeScript, FastAPI, Rust и Docker используйте определённые ключи и проектные проверки.

Сначала используйте подходящий доступный скилл. Для недостающего смотрите lock и [поиск через find-skills](../skills/setup-agent-skills/references/discovery.md). Если подходящий профиль ещё не одобрен, применяйте [справки по рискам](../skills/setup-agent-skills/references/change-risks.md).

## Навигация по крупным проектам

Graphify полезен, когда нужно выяснить, как связаны несколько модулей или сервисов. Его подключают отдельно к конкретному проекту. Для первого прогона можно построить локальный граф только по коду с `--code-only`. Используйте граф для поиска нужных файлов и сверяйте связи по исходникам. [Установка и команды Graphify](https://github.com/Graphify-Labs/graphify#install)

## Спецификации и архив

[Спецификации deliver-feature](../skills/deliver-feature/references/specs.md) используют формат, совместимый с [OpenSpec](https://github.com/Fission-AI/OpenSpec) (MIT): `openspec/specs`, `openspec/changes/<имя>` и архив. CLI и скиллы OpenSpec не входят в набор: проверку задач, слияние дельт и архивацию делает `project-map.mjs archive`. Если команде нужна полная валидация, установите OpenSpec в проект отдельно; RENAMED-дельты наш скрипт не проверяет.

## Ручной выбор

Для установки одобренного профиля передайте имя в `skill-lock.mjs install`. Состав реестра, команды и обновление описаны в [установке из lock](../skills/setup-agent-skills/references/installation.md).
