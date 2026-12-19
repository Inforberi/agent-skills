# Установка из skills.lock

Запускай [установщик](../scripts/skill-lock.mjs) из корня проекта (нужен Node.js 22.20+). Идентификатор клиента `<client>` бери из `.agent/client.json` или [clients.json](../assets/clients.json).

```sh
node "/path/to/setup-agent-skills/scripts/skill-lock.mjs" init
node "/path/to/setup-agent-skills/scripts/skill-lock.mjs" route --query "<запрос>" --detail lang:python framework:fastapi
node "/path/to/setup-agent-skills/scripts/skill-lock.mjs" install --agent "<client>" --revision "$REVISION" deliver-feature execute-task scout
```

`init` дополняет [реестр](../assets/skills.lock) профилями набора, сохраняя проектные записи. `route` поддерживает ключи, `--query`, `--loaded` и `--detail`. Внешний источник берётся по SHA записи, профили набора — по [ревизии набора](revision.md). Используй `--dry-run` для предпросмотра и `--explicit` только по прямому запросу к записи с `explicit: true`.

После установки запусти `doctor --agent "<client>" --revision "$REVISION" ИМЕНА` (для клиента с `skillsCliAgent: null` проверь файлы в `.agents/skills` вручную). При частичном сбое повтори только недостающие.

Повторный install пропускает проверенные копии. Для смены SHA используй update. Удаление — `remove --agent <client> --revision SHA ИМЕНА` (сначала `--dry-run`). Проверенные копии переносятся в локальный .agent-skills-removed-* для восстановления по прежним путям. Не коммить резерв. Сначала убери клиентские ссылки. Общие реестры сохраняются. Для снятия общего блока и выбранных копий выполни `install-project-rules.mjs --remove --client <client>`. Немаркированные импорты сохраняются.
