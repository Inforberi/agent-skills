# Опциональные хуки проекта

Подключайте только после явного разрешения. Хуки исполняют команды проекта. Проверьте конфигурацию и скрипт перед включением. Установщик скиллов настройки клиента не меняет.

1. Выберите пример под клиент из [clients.json](../assets/clients.json): [Codex](../assets/hooks/codex.json), [Claude Code](../assets/hooks/claude.json), [Gemini CLI](../assets/hooks/gemini.json). Объедините с конфигом из `hooks.configPath`, сохранив действующие настройки, и укажите абсолютный путь к [обработчику](../scripts/project-hook.mjs).
2. `SessionStart` сбрасывает `.agent/read-ledger.json`, выводит краткую сводку и обновляет `.agent/stack.json`. В клиентах без хуков запускайте `detect-stack.mjs --write` вручную.
3. Подключайте пару `before-read` и `after-read` для Read/read_file. Первый подсказывает недостающие диапазоны, второй учитывает только текст, сверенный с файлом. При доступных ID журналы и снимки разделены по сеансу и исполнителю (суффикс хеша). Без ID используется общий файл. Shell-чтения не учитываются. Подсказка не запрещает повтор.
4. `pre-compact` / `post-compact` (`PreCompact`, `PostCompact` и `SessionStart` с `compact`) сбрасывают `.agent/read-ledger.json`, автоматически сохраняют снимок ветки и `git status --short` в `.agent/compact-snapshot.json`, восстанавливают активный `.agent/task-state.md` (с изоляцией по `BRANCH:`) и удаляют завершённый (`STATUS: done`).
5. `after-edit` (`PostToolUse` / `AfterTool`) запускает проверенный [скрипт](../assets/hooks/quick-check.example.sh) с форматтером и быстрым линтом проекта (для проверки одного файла используйте `after-file-edit`). При успехе обработчик молчит; при сбое передаёт статус и хвост вывода.
