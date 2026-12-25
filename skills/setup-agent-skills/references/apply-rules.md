# Запиши общие правила

Возьми [шаблон](project-rules.md) и [установщик правил](../scripts/install-project-rules.mjs) из закреплённой ревизии и запусти из корня проекта, указав клиент из [clients.json](../assets/clients.json):

```sh
node "/path/to/setup-agent-skills/scripts/install-project-rules.mjs" --client "<client>"
```

Флаг `--client` можно повторять для нескольких клиентов. Для `codex`, `antigravity`, `opencode` и `generic` обновляется управляемый блок в `AGENTS.md`. Для `claude-code` (`CLAUDE.md`) и `gemini-cli` (`GEMINI.md`) добавляется импорт `@AGENTS.md` (флаг `--claude-import` сохранён как алиас `--client claude-code`). Для `cursor` создаётся `.cursor/rules/agent-skills.mdc`, для `github-copilot` обновляется `.github/copilot-instructions.md`.

**Ручная установка.** Если скрипт недоступен или отклонил импорт из-за цикла или симлинка, проверь цепочку и перенеси шаблон между точными строками `<!-- Inforberi/agent-skills:start -->` и `<!-- Inforberi/agent-skills:end -->`, сохраняя пользовательский текст. При прерванной записи проверь `.agent-skills-install.lock` и резервные копии перед повтором.

Вне блока запиши согласованную команду проверки и рабочий каталог, если их нет. Обнаружение команды само не даёт разрешения на запуск. Пользовательские инструкции сохраняй; о конфликтах сообщай с файлом и строкой.
