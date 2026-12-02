# Agent Skills

Набор определяет стек проекта, подбирает подходящие скиллы и закрепляет источники установки. Для интерфейсов он задаёт короткий контракт `design.md` и статическую проверку `check-ui`.

## Быстрый старт

Из корня проекта в Codex попросите «Подключи Agent Skills по инструкции из https://github.com/Inforberi/agent-skills». Для установки через терминал нужны Git, Node.js 22.20 или новее и Codex CLI.

```sh
REVISION=$(git ls-remote --exit-code https://github.com/Inforberi/agent-skills.git refs/heads/main | cut -f1)
npx --yes skills@1.7.4 add "https://github.com/Inforberi/agent-skills.git#${REVISION:?Нужен SHA ревизии}" --agent codex --skill setup-agent-skills --yes
codex 'Используй setup-agent-skills и настрой этот проект'
```

Для Claude Code замените `codex` в установке на `claude-code` и запустите `claude`. После общей настройки откройте новый чат, чтобы клиент перечитал правила. Для обновления попросите `setup-agent-skills` обновить набор до нужной ревизии.

## Как выбираются скиллы

1. `detect-stack` определяет язык, фреймворк, версии и рабочие каталоги. Git diff подсказывает затронутые области. Путь к модулю ограничивает область в монорепозитории.
2. Агент берёт подходящий доступный скилл. Для недостающего проверяет одобренные записи в проектном `skills.lock`. Если записи нет, ищет через `find-skills`, отдавая приоритет разработчикам языка, фреймворка или инструмента.
3. После одобрения источника и полного SHA агент добавляет запись в lock. Установщик набора принимает только имена из lock.

Новый профиль добавляется записью с ключами `lang:*`, `framework:*`, `db:*` или `concern:*`. Язык и профиль связывает lock. [Каталог](docs/catalog.md) · [Поиск и одобрение](skills/setup-agent-skills/references/discovery.md) · [Установка из lock](skills/setup-agent-skills/references/installation.md)

## UI и антислоп

Для нового экрана или существенного редизайна работа начинается с `design.md`. Возьмите согласованные токены, реальные данные и компонентную основу проекта. После сборки выполните `check-ui` на затронутых файлах. При переносе, визуальной правке или ревью макета агент автоматически подключает закреплённый Unslop для сверки композиции, иерархии и текста. [Шаблон](skills/product-ui/templates/design.md) · [Команда и ограничения проверки](skills/product-ui/references/design.md) · [Unslop для макетов](skills/setup-agent-skills/references/mockup-review.md)

## Отладка, хуки и проверка

Для бага с неизвестной причиной есть [справка по отладке](skills/deliver-feature/references/debug.md). Примеры хуков для Codex и Claude Code загружают сводку при старте и запускают форматтер с быстрым линтом после поддерживаемых правок. Хуки исполняют команды проекта. Подключайте их после просмотра и явного разрешения. [Хуки](skills/setup-agent-skills/references/hooks.md)

Для разработки набора установите [tiktoken 0.12.0](https://github.com/openai/tiktoken/releases/tag/0.12.0) в Python-окружение и выполните `make check`. Команда проверяет ссылки, lock, статический бюджет и тестовые сценарии. `python3 scripts/check-budget.py --report` показывает объём инструкций по `o200k_base`. [Критерии приёмки](examples/acceptance.md) · [Методика измерений](evals/README.md)

## Лицензии сторонних материалов

Локальная адаптация Ponytail распространяется по [MIT](skills/ponytail/LICENSE). Unslop Дамира Соколовского и адаптированные материалы имеют лицензию [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Источники и закреплённые версии указаны в [каталоге](docs/catalog.md) и [skills.lock](skills.lock).
