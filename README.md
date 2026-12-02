# Agent Skills

Набор определяет стек проекта, подбирает нужные скиллы и закрепляет источники установки. Агент учитывает действующую архитектуру, переиспользует подходящий код и проверяет результат по масштабу изменений.

## Быстрый старт

Из корня проекта в Codex попросите «Подключи Agent Skills по инструкции из https://github.com/Inforberi/agent-skills». Для установки через терминал нужны Git, Node.js 22.20 или новее и Codex CLI.

```sh
REVISION=$(git ls-remote --exit-code https://github.com/Inforberi/agent-skills.git refs/heads/main | cut -f1)
npx --yes skills@1.7.4 add "https://github.com/Inforberi/agent-skills.git#${REVISION:?Нужен SHA ревизии}" --agent codex --skill setup-agent-skills --yes
codex 'Используй setup-agent-skills и настрой этот проект'
```

Для Claude Code замените `codex` в установке на `claude-code` и запустите `claude`. После общей настройки откройте новый чат, чтобы клиент перечитал правила. Для обновления попросите `setup-agent-skills` обновить набор до нужной ревизии.

## Как выбираются скиллы

1. `detect-stack` определяет технологии, рабочие каталоги и команды проверки. JSON включает сигналы из diff и `context.dependencyChanges` с добавленными и удалёнными зависимостями из `package.json` и `composer.json`.
2. Агент берёт подходящий доступный скилл. Для недостающего проверяет одобренные записи в проектном `skills.lock`. Если записи нет, ищет через `find-skills`, отдавая приоритет разработчикам языка, фреймворка или инструмента.
3. После одобрения источника и полного SHA агент добавляет запись в lock. При обнаружении новой зависимости или риска он повторяет подбор для затронутой области и расширяет приёмку. `doctor` сверяет установленные копии, `update` обновляет выбранные до одобренного SHA. [Контроль версий](skills/setup-agent-skills/references/revision.md)

Новый профиль добавляется записью с ключами `lang:*`, `framework:*`, `db:*` или `concern:*`. Язык и профиль связывает lock. [Каталог](docs/catalog.md) · [Поиск и одобрение](skills/setup-agent-skills/references/discovery.md) · [Установка из lock](skills/setup-agent-skills/references/installation.md)

## Архитектура и интерфейсы

Для сложной типовой задачи агент оценивает зрелые готовые решения. Простую локальную логику реализует средствами проекта, если это снижает стоимость поддержки. [Выбор реализации](skills/deliver-feature/references/architecture.md)

Для нового UI или существенного редизайна агент исследует пользовательский сценарий и визуальные референсы, переиспользует компоненты и действующий дизайн-контракт. Для точного переноса сверяет рендер с макетом, для редизайна — с исходной версией. Unslop автоматически участвует в работе с макетом. [Исследование](skills/design-from-brief/references/design-research.md) · [Сверка рендера](skills/product-ui/references/visual-verification.md) · [Unslop](skills/setup-agent-skills/references/mockup-review.md)

## Отладка, хуки и проверка

Для бага с неизвестной причиной есть [справка по отладке](skills/deliver-feature/references/debug.md). Примеры хуков для Codex и Claude Code загружают сводку при старте и запускают форматтер с быстрым линтом после поддерживаемых правок. Хуки исполняют команды проекта. Подключайте их после просмотра и явного разрешения. [Хуки](skills/setup-agent-skills/references/hooks.md)

Для разработки набора установите [tiktoken 0.12.0](https://github.com/openai/tiktoken/releases/tag/0.12.0) в Python-окружение и выполните `make check`. Команда проверяет ссылки, lock, статический бюджет и тестовые сценарии. `python3 scripts/check-budget.py --report` показывает объём инструкций по `o200k_base`. [Критерии приёмки](examples/acceptance.md) · [Методика измерений](evals/README.md)

## Лицензии сторонних материалов

Локальная адаптация Ponytail распространяется по [MIT](skills/ponytail/LICENSE). Unslop Дамира Соколовского и адаптированные материалы имеют лицензию [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Источники и закреплённые версии указаны в [каталоге](docs/catalog.md) и [skills.lock](skills.lock).
