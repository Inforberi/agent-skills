# Agent Skills

Клиентонезависимый набор для ИИ-агентов: сам определяет среду и стек проекта, распределяет работу между оркестратором и младшей моделью, экономит контекст и подбирает недостающие скиллы из закреплённых ревизий.

## Быстрый старт

Из корня проекта попросите агента: «Подключи Agent Skills по инструкции из https://github.com/Inforberi/agent-skills». Для установки через терминал нужны Git и Node.js 22.20 или новее.

Поддерживаемые клиенты (`<client>`): `codex`, `claude-code`, `gemini-cli`, `antigravity`, `cursor`, `github-copilot`, `opencode`. Реестр и пути описаны в [clients.json](skills/setup-agent-skills/assets/clients.json).

```sh
REVISION=$(git ls-remote --exit-code https://github.com/Inforberi/agent-skills.git refs/heads/main | cut -f1)
npx --yes skills@1.7.4 add "https://github.com/Inforberi/agent-skills.git#${REVISION:?Нужен SHA ревизии}" --agent <client> --skill setup-agent-skills --yes
```

Затем запустите в клиенте запрос `Используй setup-agent-skills и настрой этот проект`. После настройки откройте новый сеанс, чтобы клиент перечитал правила.

## Как работают роли и экономия контекста

- **Клиент и уровни моделей:** [detect-client](skills/setup-agent-skills/scripts/detect-client.mjs) определяет среду и сохраняет `.agent/client.json` и `.agent/models.json` (`orchestrator`, `executor`, `scout`, `reviewer`).
- **Оркестратор и исполнитель:** локальную правку (до ~30 строк) и архитектурные решения делает сильная модель; поиск без кода передаётся [scout](skills/scout/SKILL.md), а механические правки — [execute-task](skills/execute-task/SKILL.md) с пакетом от [context-pack](skills/setup-agent-skills/scripts/context-pack.mjs).
- **Тихие проверки и кеш:** [quiet-run](skills/setup-agent-skills/scripts/quiet-run.mjs) печатает одну строку при успехе и хвост ошибки при сбое; [detect-stack](skills/setup-agent-skills/scripts/detect-stack.mjs) кеширует сводку по отпечатку манифестов.

## Как выбираются скиллы

1. Для известной локальной правки агент начинает с кода и целевой проверки. Когда область неизвестна, `detect-stack` показывает технологии, команды, риски и `context.changedKeys` / `dependencyChanges`.
2. `skill-lock.mjs route --query "<запрос>" --detail` подбирает до двух профилей стека и одного профиля задачи из `skills.lock`, используя триггеры запроса и ключи стека.
3. Недостающий скилл ищется командой `skill-lock.mjs find "<запрос>"` с приоритетом доверенных авторов ([trusted-sources.json](skills/setup-agent-skills/assets/trusted-sources.json)). Добавление в `skills.lock` выполняется через `approve` после подтверждения (или `--auto`, если пользователь включил `.agent/discovery-policy.json`). `doctor` и `update` проверяют и обновляют копии по полному SHA. [Каталог](docs/catalog.md) · [Поиск](skills/setup-agent-skills/references/discovery.md) · [Установка](skills/setup-agent-skills/references/installation.md)

## Архитектура и интерфейсы

Для сложной типовой задачи агент оценивает зрелые готовые решения; простую локальную логику реализует средствами проекта. [Выбор реализации](skills/deliver-feature/references/architecture.md)

Для нового UI или редизайна агент переиспользует компоненты и дизайн-контракт, а при работе с макетом сверяет рендер и подключает Unslop. [Исследование](skills/design-from-brief/references/design-research.md) · [Сверка рендера](skills/product-ui/references/visual-verification.md) · [Unslop](skills/setup-agent-skills/references/mockup-review.md)

## Отладка, хуки и проверка

Для бага с неизвестной причиной есть [справка по отладке](skills/deliver-feature/references/debug.md). Опциональные хуки (`SessionStart`, `before-read` с журналом повторного чтения `.agent/read-ledger.json`, `after-edit`) описаны в [hooks.md](skills/setup-agent-skills/references/hooks.md).

Для разработки набора установите [tiktoken 0.12.0](https://github.com/openai/tiktoken/releases/tag/0.12.0) в Python-окружение и выполните `make check`. Анализ реальных сессий доступен в [analyze-session.mjs](scripts/analyze-session.mjs), многоклиентские проверки — в [evals/run.mjs](evals/run.mjs). [Критерии приёмки](examples/acceptance.md) · [Методика измерений](evals/README.md)

## Лицензии сторонних материалов

Локальная адаптация Ponytail распространяется по [MIT](skills/ponytail/LICENSE). Unslop Дамира Соколовского и адаптированные материалы имеют лицензию [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Источники и закреплённые версии указаны в [каталоге](docs/catalog.md) и [skills.lock](skills.lock).
