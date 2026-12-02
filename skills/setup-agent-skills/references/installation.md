# Установка из skills.lock

Запускай [установщик](../scripts/skill-lock.mjs) из корня проекта. Путь ниже означает установленную копию `setup-agent-skills`. Для CLI нужен Node.js 22.20 или новее.

```sh
node "/path/to/setup-agent-skills/scripts/skill-lock.mjs" init
node "/path/to/setup-agent-skills/scripts/skill-lock.mjs" route lang:python framework:fastapi concern:data
node "/path/to/setup-agent-skills/scripts/skill-lock.mjs" install --agent codex --revision "$REVISION" deliver-feature
```

`init` дополняет [реестр](../assets/skills.lock) новыми профилями набора и сохраняет проектные записи. Прежняя стандартная запись Unslop получает маршрут по макету. `route` принимает ключи задачи и повторяемый `--loaded`. Внешний источник берётся по SHA записи, профили набора — по [ревизии набора](revision.md). Используй `--dry-run` для предварительного просмотра установки. Флаг `--explicit` применяется только по прямому запросу к записи с `explicit: true`. Для Claude Code клиент — `claude-code`.

После установки запусти `doctor --agent codex --revision "$REVISION" ИМЕНА` тем же скриптом. Для ручной установки сверь запись lock и файлы утверждённого снимка через штатные средства клиента. При частичном сбое повтори только недостающие из того же снимка.
