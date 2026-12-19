# Agent Skills — AI-навыки для разработки и дизайна

Agent Skills — набор инструкций и инструментов для AI-агентов, которые пишут код, исправляют ошибки, проектируют интерфейсы и работают с существующими проектами. Он помогает агенту находить готовые компоненты, выбирать подходящие проверки и использовать контекст по задаче. Поддерживаются Codex, Claude Code, Gemini CLI, Cursor и другие клиенты.

Набор подходит для нового приложения и существующего репозитория. Он учитывает правила проекта и не требует менять его архитектуру. Скриптам нужен Node.js 22.20+; сторонние npm-зависимости для них не нужны.

[Быстрый старт](#быстрый-старт) · [Инструкция для агента](#инструкция-для-ии-агента-если-пользователь-дал-ссылку-на-этот-репозиторий) · [Навыки и скрипты](#что-есть-в-репозитории-что-и-для-чего) · [Каталог интеграций](docs/catalog.md) · [Проверка и evals](#проверка-набора-телеметрия-и-evals)

Начните с результата и соглашений проекта. Для локальной задачи достаточно ближайшего примера и проверки по риску. Для общего контракта проследите [потребителей](skills/deliver-feature/references/impact-analysis.md). [Переиспользуйте](skills/deliver-feature/references/capabilities.md) готовое, собирайте из компонентов. Предлагайте библиотеку, когда она упрощает разработку и поддержку. Новые тесты, документы и архитектурные изменения зависят от задачи и требований проекта.

- **Независимость от клиента и модели.** Работает в Codex, Claude Code, Gemini CLI, Antigravity, Cursor, GitHub Copilot, OpenCode и любом другом клиенте через единый реестр [clients.json](skills/setup-agent-skills/assets/clients.json).
- **Делегирование по необходимости.** Используйте доступные модели из `.agent/models.json` при разрешении и реальной выгоде.
- **Работа с контекстом.** Точечное чтение, компактные пакеты контекста и ограниченный вывод команд помогают сокращать лишние обращения. Фактическая экономия зависит от задачи и клиента.
- **Умный подбор и безопасный поиск скиллов.** Нужные профили подключаются по стеку и запросу через `skills.lock`, а недостающие ищутся у доверенных авторов и закрепляются по полному 40-символьному SHA.

---

## Быстрый старт

### Вариант 1: через запрос к агенту

Откройте ваш проект в AI-клиенте с доступом к терминалу и попросите:

> Подключи Agent Skills по инструкции из https://github.com/Inforberi/agent-skills

Агент изучит существующие инструкции, определит клиент и стек, подберёт необходимые навыки и сообщит, что установлено. Новые внешние навыки и хуки подключаются с учётом разрешений проекта и пользователя.

### Вариант 2: через терминал

Нужны `git` и Node.js `22.20+`. Подставьте `<client>` из таблицы ниже:

```sh
REVISION=$(git ls-remote --exit-code https://github.com/Inforberi/agent-skills.git refs/heads/main | cut -f1)
npx --yes skills@1.7.4 add "https://github.com/Inforberi/agent-skills.git#${REVISION:?Нужен SHA ревизии}" --agent <client> --skill setup-agent-skills --yes
```

Затем в клиенте напишите: `Используй setup-agent-skills и настрой этот проект`. После настройки откройте новый сеанс, чтобы клиент перечитал правила.

Пример для Codex: используйте `--agent codex` в команде выше. Для остальных клиентов подставьте идентификатор из таблицы. Установка через `npx` требует доступа к сети и загружает Skills CLI; перечень поддерживаемых им идентификаторов проверяйте в используемой версии CLI.

### Примеры запросов после установки

- «Исправь ошибку сохранения и проверь основной сценарий».
- «Добавь страницу клиентов, используй существующие таблицы и формы».
- «Реализуй экран по этому макету Figma».
- «Подготовь изображения для лендинга в едином стиле».
- «Найди потребителей этого API и оцени влияние изменения».

### Поддерживаемые клиенты

| Клиент (`--agent` / `--client`) | Файл инструкций | Каталог скиллов | Хуки |
| --- | --- | --- | --- |
| `codex` | `AGENTS.md` | `.agents/skills` | `.codex/hooks.json` (`SessionStart`, `PreToolUse`, `PreCompact`, `PostCompact`, `PostToolUse`) |
| `claude-code` | `CLAUDE.md` (`@AGENTS.md`) + `AGENTS.md` | `.claude/skills` | `.claude/settings.json` (`SessionStart`, `PreToolUse`, `PreCompact`, `PostCompact`, `PostToolUse`) |
| `gemini-cli` | `GEMINI.md` (`@AGENTS.md`) + `AGENTS.md` | `.gemini/skills` | `.gemini/settings.json` (`SessionStart`, `BeforeTool`, `AfterTool`) |
| `antigravity` | `AGENTS.md` | `.agents/skills` | нет (ручной вызов скриптов) |
| `cursor` | `.cursor/rules/agent-skills.mdc` + `AGENTS.md` | `.cursor/skills` | `.cursor/hooks.json` (`beforeReadFile`, `afterFileEdit`) |
| `github-copilot` | `.github/copilot-instructions.md` + `AGENTS.md` | `.github/skills` | нет |
| `opencode` | `AGENTS.md` | `.agents/skills` | нет |
| `generic` | `AGENTS.md` | `.agents/skills` | нет |

---

## Инструкция для ИИ-агента (если пользователь дал ссылку на этот репозиторий)

Если пользователь попросил подключить набор к проекту, работай из корня его проекта. Сначала проверь существующие инструкции, доступный клиент и разрешения. Если репозиторий Agent Skills ещё не доступен локально, установи `setup-agent-skills` по команде выше или используй уже установленную копию. Пути к скриптам ниже относятся к каталогу установленного навыка, а не к корню целевого проекта.

Выполни эти шаги по порядку:

1. **Определи клиент и модели.** Сверь проектные инструкции и `detect-client.mjs`. Сохраняй через `--write` и `--models` только необходимые настройки подтверждённых моделей.
2. **Определи стек и проверки.** Запусти `detect-stack.mjs --write` — скрипт сохранит `.agent/stack.json` с языками, фреймворками, командами проверки и рисками.
3. **Инициализируй и подбери скиллы.** Выполни `skill-lock.mjs init` и `skill-lock.mjs route --query "<запрос>" --detail <ключи из stack.json>`. Сначала проверь уже доступные профили и инструменты. Для нужных незакрытых ключей предложи кандидатов через `skill-lock.mjs find "<запрос>"` и добавь одобренные через `approve`.
4. **Установи скиллы и правила.** Получи полный SHA ревизии набора по [инструкции](skills/setup-agent-skills/references/revision.md). Передай его как `--revision` в `skill-lock.mjs install` и `doctor`, затем запиши управляемый блок правил через `install-project-rules.mjs --client <client>`. Сохраняй существующие правила и изменения пользователя.
5. **Соблюдай границы разрешений.** Не включай хуки и автоодобрение скиллов без явного согласия пользователя. В итоге назови выбранный клиент, установленные скиллы, SHA ревизии и обновлённый файл инструкций.

---

## Что есть в репозитории («что и для чего»)

### Скиллы

| Категория | Скилл | Для чего нужен |
| --- | --- | --- |
| Настройка и процесс | [`setup-agent-skills`](skills/setup-agent-skills/SKILL.md) | Подключает набор к проекту, определяет клиент/стек, ставит и обновляет скиллы. |
| Настройка и процесс | [`deliver-feature`](skills/deliver-feature/SKILL.md) | Ведёт сложные задачи, отладку неизвестных сбоев, делегирование и приёмку по diff. |
| Настройка и процесс | [`ponytail`](skills/ponytail/SKILL.md) | Режим минимально достаточного изменения без лишних абстракций (MIT). |
| Настройка и процесс | [`grilling`](skills/grilling/SKILL.md) | Допрос по плану раундами вопросов с рекомендуемыми ответами до общего понимания; глоссарий и ADR по запросу (MIT, адаптация mattpocock/skills). |
| Роли субагентов | [`execute-task`](skills/execute-task/SKILL.md) | Строгий протокол для `executor`: читать только указанные диапазоны и отвечать в ≤ 10 строк. |
| Роли субагентов | [`scout`](skills/scout/SKILL.md) | Протокол поиска только на чтение: возвращает `path:start-end` без содержимого файлов. |
| Роли субагентов | [`code-review`](skills/code-review/SKILL.md) | Протокол для `reviewer`: независимая проверка `git diff`, контрактов и рисков в ≤ 15 строк. |
| Бэкенд и базы данных | [`go-backend`](skills/go-backend/SKILL.md) | API, сервисы и конкурентный код на Go. |
| Бэкенд и базы данных | [`postgresql`](skills/postgresql/SKILL.md) | SQL-запросы, транзакции, изоляция, блокировки, RLS и миграции PostgreSQL. |
| Веб-фреймворки | [`nextjs`](skills/nextjs/SKILL.md) | Маршруты, серверные границы, рендеринг и кеширование в Next.js. |
| Веб-фреймворки | [`sveltekit`](skills/sveltekit/SKILL.md) | Маршруты, загрузка данных и формы в SvelteKit. |
| UI и дизайн | [`visual-assets`](skills/visual-assets/SKILL.md) | Подготовка изображений, иллюстраций и адаптивных вариантов. |
| UI и дизайн | [`product-ui`](skills/product-ui/SKILL.md) | Веб-экраны, состояния, UX-тексты и автопроверка нарушений (`check-ui.mjs`). |
| UI и дизайн | [`design-system`](skills/design-system/SKILL.md) | Темизация, дизайн-токены, типографика, отступы и базовые компоненты. |
| UI и дизайн | [`design-from-brief`](skills/design-from-brief/SKILL.md) | Проектирование экрана или потока по задаче без готового макета. |
| UI и дизайн | [`build-from-design`](skills/build-from-design/SKILL.md) | Точная реализация интерфейса по макету, скриншоту или спецификации. |
| UI и дизайн | [`openpencil-workflow`](skills/openpencil-workflow/SKILL.md) | Замеры и правка кадров через локальный OpenPencil MCP. |
| Внешний профиль в lock | `unslop` (в [skills.lock](skills.lock)) | Полное ревью макета, редизайн или перенос макета в код (CC BY 4.0). |

### Скрипты

| Скрипт | Зачем нужен | Типовая команда |
| --- | --- | --- |
| [`detect-client.mjs`](skills/setup-agent-skills/scripts/detect-client.mjs) | Определяет клиент и записывает `.agent/client.json` и `.agent/models.json`. | `node .../detect-client.mjs --write` |
| [`detect-stack.mjs`](skills/setup-agent-skills/scripts/detect-stack.mjs) | Определяет стек, команды проверок, риски по diff и кеширует сводку. | `node .../detect-stack.mjs --write` |
| [`install-project-rules.mjs`](skills/setup-agent-skills/scripts/install-project-rules.mjs) | Безопасно записывает управляемый блок правил и импорты для выбранных клиентов. | `node .../install-project-rules.mjs --client <id>` |
| [`skill-lock.mjs`](skills/setup-agent-skills/scripts/skill-lock.mjs) | Управляет `skills.lock`: `init`, `route`, `find`, `approve`, `install`, `doctor`, `update`, [удаление](skills/setup-agent-skills/references/installation.md). | `node .../skill-lock.mjs route --query "..." --detail` |
| [`context-pack.mjs`](skills/setup-agent-skills/scripts/context-pack.mjs) | Вырезает нужные строки/`#Symbol`/сигнатуры, ищет тесты и собирает карточку поручения. | `node .../context-pack.mjs --card --goal "..." file#Sym` |
| [`quiet-run.mjs`](skills/setup-agent-skills/scripts/quiet-run.mjs) | Запускает проверку тихо: одна строка при успехе, первая распознанная ошибка и конец вывода при сбое. Записывает результат в `.agent/last-check.json` (`--no-record` отключает). | `node .../quiet-run.mjs -- npm test` |
| [`affected-checks.mjs`](skills/setup-agent-skills/scripts/affected-checks.mjs) | По изменённым файлам предлагает целевые проверки (Go-пакеты и зависимые, vitest/jest related, pytest, cargo) и полную проверку модуля; помечает риски, учитывает объявленных потребителей JS и команды проекта. | `node .../affected-checks.mjs` |
| [`project-map.mjs`](skills/setup-agent-skills/scripts/project-map.mjs) | `check` сверяет записи `.agent/map.md` с git (MISSING/STALE, SPEC-STALE для `SPEC:`) и показывает незавершённые `openspec/changes`; `archive <имя>` проверяет задачи и слияние дельт и переносит изменение в архив; `symbols` выдаёт ранжированную карту определений в бюджете токенов. | `node .../project-map.mjs symbols src --budget 800` |
| [`project-hook.mjs`](skills/setup-agent-skills/scripts/project-hook.mjs) | Единый обработчик хуков `session`, `before-read`/`after-read` (включая простые shell-чтения), `stop` (требует свежую проверку перед завершением) и `after-edit`/`after-file-edit`. | Вызывается из конфига хуков клиента |
| [`check-ui.mjs`](skills/product-ui/scripts/check-ui.mjs) | Проверяет стили и разметку на соответствие дизайн-контракту (`design.md`). | `node .../check-ui.mjs` |
| [`analyze-session.mjs`](scripts/analyze-session.mjs) | Разбирает JSONL-логи Claude, Codex и Gemini/Antigravity, ищет лишние чтения и проверки. | `node scripts/analyze-session.mjs session.jsonl` |
| [`evals/run.mjs`](evals/run.mjs) | Прогоняет многоклиентские сценарии проверки (`--dry-run` или живой CLI). | `node evals/run.mjs --client generic --scenario all --dry-run` |

### Какие файлы появляются в вашем проекте

| Путь | Назначение |
| --- | --- |
| `AGENTS.md` и файл клиента | Общий управляемый блок правил (`<!-- Inforberi/agent-skills:start --> ... :end -->`), не затирающий ваши правила. |
| `skills.lock` / `skills-lock.json` | Утверждённые источники с полными SHA, лимитами токенов и квитанция установленных копий. |
| `.agent/client.json` | Определённый клиент и его возможности (`subagents`, `hooks`, `skillsDir`). |
| `.agent/models.json` | Соответствие уровней (`orchestrator`, `executor`, `scout`, `reviewer`) доступным моделям. |
| `.agent/stack.json` | Кэшируемая сводка стека, команд проверки, зависимостей и рисков проекта. |
| `.agent/cache/` | Локальный кеш отпечатков манифестов (`stack-cache.json`) и сигнатур файлов (`context-pack.json`). |
| `.agent/read-ledger.json` | Журнал чтений в сеансе для хука `before-read` (сбрасывается на `SessionStart` и `PreCompact`). |
| `.agent/map.md` | Память проекта: строка на модуль с коммитом, входом, ограничениями и проверкой; свежесть проверяет `project-map.mjs check`. |
| `.agent/last-check.json` | Отпечаток рабочей копии и статус последнего запуска `quiet-run.mjs` для хука `stop`. |
| `.agent/task-state.md` | Опциональный компактный снимок длинной задачи для восстановления после сжатия контекста. |
| `openspec/specs/<область>/spec.md` | Текущий контракт поведения области (требования и сценарии GIVEN/WHEN/THEN); используется по договорённости, см. [спецификации](skills/deliver-feature/references/specs.md). |
| `openspec/changes/<имя>/`, `openspec/changes/archive/` | Активное изменение (proposal, tasks, дельты) и датированный архив завершённых; архив агент читает только по запросу истории. |
| `.agent/discovery-policy.json` | Опциональная локальная политика автоодобрения чистых доверенных скиллов (`autoApproveTrusted`). |

---

## Как работает экономия токенов и оркестрация

1. **Выбор навыков.** `skill-lock.mjs route --query --detail --changed-key ...` ранжирует профили по запросу и изменённой области. По умолчанию он предлагает до двух профилей стека и одного профиля задачи, а остальные возвращает в `deferredSkills`. Загрузкой инструкций управляет клиент и агент.
2. **Контекст по задаче.** Начните с публичного входа, сигнатур и тестов. При необходимости проверьте потребителей и [навигатор проекта](skills/deliver-feature/references/capabilities.md). Расширяйте чтение при риске, изменении или утрате контекста. После правок проверьте diff, индекс и новые файлы. Повторяйте успешные проверки при изменении значимых входов.
3. **Делегирование** допускается с разрешения, если экономит работу с учётом подготовки, приёмки и риска переделок.
   - **Локальная правка или архитектура:** делает сам `orchestrator` без запуска субагентов.
   - **Неизвестное место в коде:** помогает `scout` со скиллом `scout` — возвращает до 15 строк `path:start-end` без дампа кода.
   - **Механические или независимые правки:** `context-pack.mjs --card` собирает карточку (`GOAL / CWD / FILES / CONTRACTS / DO NOT / CHECK / REPORT`) с точными диапазонами без дублирования кода (`--embed` — только если у исполнителя нет доступа к чтению), её выполняет `executor` со скиллом `execute-task` и отчитывается ≤ 10 строками.
   - **Приёмка:** `orchestrator` сверяет изменения и результат `CHECK`; после двух сбоев исполнителя задачу забирает сам.

Подробные правила: [handoff.md](skills/deliver-feature/references/handoff.md) · [client-delegation.md](skills/setup-agent-skills/references/client-delegation.md).

---

## Поиск новых скиллов и безопасность

1. Если для технологии или задачи нет профиля в `skills.lock`, `route --query --detail` возвращает список `suggestedFinds` с готовыми запросами.
2. `skill-lock.mjs find "<запрос>"` фильтрует шум CLI и сортирует кандидатов с приоритетом доверенных авторов из [trusted-sources.json](skills/setup-agent-skills/assets/trusted-sources.json).
3. По умолчанию новый скилл добавляется в `skills.lock` только после просмотра и ручного подтверждения (`skill-lock.mjs approve ...`). Пользователь может явно включить `.agent/discovery-policy.json` с `autoApproveTrusted: true` — тогда `approve --auto` разрешает только доверенные источники с допустимой лицензией, без скриптов/хуков и в пределах лимита токенов.
4. Установленные копии проверяются командой `skill-lock.mjs doctor --agent <client>` по SHA и хешу файлов. Подробнее: [discovery.md](skills/setup-agent-skills/references/discovery.md) · [installation.md](skills/setup-agent-skills/references/installation.md) · [revision.md](skills/setup-agent-skills/references/revision.md) · [каталог](docs/catalog.md).

---

## Опциональные хуки

Хуки исполняют команды проекта и подключаются только по явному разрешению:

- `SessionStart` сбрасывает `.agent/read-ledger.json` и обновляет `.agent/stack.json`.
- Подключайте `before-read` вместе с `after-read` из обновлённых шаблонов. Первый подсказывает недостающие диапазоны, второй учитывает полученный текст при совпадении с файлом. При доступных идентификаторах имя журнала и снимка включает хеш сеанса и исполнителя. Без них файл общий. Распознаются простые shell-чтения, неподтверждённый вывод пропускается.
- `pre-compact` (`PreCompact`) сбрасывает `.agent/read-ledger.json` перед сжатием контекста и напоминает перечитать `.agent/task-state.md`, если он ведётся.
- `stop` один раз напоминает сверить результат, если нет подтверждения FULL. Совпадение команд не гарантирует корректность поведения. При достаточной самопроверке сообщите её результат без лишнего прогона.
- `after-edit` / `after-file-edit` (`PostToolUse` / `AfterTool`) тихо прогоняет быстрый форматтер/линт и выводит хвост только при ошибке.

Примеры конфигов: [claude.json](skills/setup-agent-skills/assets/hooks/claude.json) · [codex.json](skills/setup-agent-skills/assets/hooks/codex.json) · [gemini.json](skills/setup-agent-skills/assets/hooks/gemini.json) · [инструкция по хукам](skills/setup-agent-skills/references/hooks.md).

---

### Ограничение вывода

`context-pack.mjs --card --embed` убирает повторяющиеся строки пересекающихся диапазонов. Для перегруженного символа укажите диапазон явно. Для нескольких модулей укажите проверку через `--check`. Сверяйте её рабочий каталог. При отсутствии профиля проверьте локальный пример, версии и CI. Детектор учитывает также Package.swift, Gemfile, CMakeLists.txt, build.zig, build.sbt и pubspec.yaml.

`quiet-run.mjs --log PATH -- COMMAND` при ошибке сохраняет захваченный вывод в **новый** файл с правами 0600 относительно каталога запуска. Не используйте для чувствительных логов. Действует буфер 8 МиБ. Без флага лог на диск не пишется.

## Проверка набора, телеметрия и evals

Для разработки самого репозитория `make setup` создаёт `.venv` с [tiktoken 0.12.0](https://github.com/openai/tiktoken/releases/tag/0.12.0) из `requirements-dev.txt`; `make check` использует его автоматически:

```sh
make setup
make check
.venv/bin/python scripts/check-budget.py --report
node evals/run.mjs --client generic --scenario all --dry-run
node scripts/analyze-session.mjs /path/to/session.jsonl
```

`make check` проверяет `skills.lock`, ссылки и клиентонезависимость (`check-repo.py`), бюджеты `o200k_base` включая суммарный мета-бюджет всегда загружаемых описаний (`check-budget.py`), а также все модульные и интеграционные тесты (`scripts/*.test.mjs`). Подробнее: [методика evals](evals/README.md) · [критерии приёмки](examples/acceptance.md).

---

## Лицензии сторонних материалов

Локальная адаптация Ponytail распространяется по [MIT](skills/ponytail/LICENSE). Unslop Дамира Соколовского и адаптированные материалы имеют лицензию [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Источники и закреплённые версии указаны в [каталоге](docs/catalog.md) и [skills.lock](skills.lock).
