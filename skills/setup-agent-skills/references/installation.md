# Установка из skills.lock

Запускай [skill-lock.mjs](../scripts/skill-lock.mjs) из корня проекта с Node.js 22.20+. В чате и режиме чтения установка не нужна. Определи CLIENT по [реестру](../assets/clients.json), REVISION по [ревизии](revision.md), LOCK — путь к скрипту.

```sh
node "$LOCK" init
node "$LOCK" plan build-from-design
node "$LOCK" install --dry-run --agent "$CLIENT" --revision "$REVISION" build-from-design
node "$LOCK" install --agent "$CLIENT" --revision "$REVISION" build-from-design
node "$LOCK" doctor --agent "$CLIENT" --revision "$REVISION" --expect build-from-design
```

`init` дополняет lock и мигрирует штатные поля, сохраняя проектные списки и закрепления. Проверь diff. `plan` разрешает `installRequires` (файлы), `requires` (спутники), `optional` (только через `--with NAME` по необходимости). Установка не означает чтение. Внешний профиль — только с [одобрением](discovery.md) и `--allow-external NAME`; `--explicit` дополнительно для `explicit: true`.

После install/update проверяются файлы, источник, SHA и хеш квитанции CLI. Пустой doctor неуспешен. После сбоя повтори недостающее. Смена SHA — `update`; изменённые копии не перезаписываются.

**Generic:** `plan --agent generic NAME`, скопируй локальные папки из проверенной ревизии по правилам хоста. Upstream ID отсутствует. Матрица [реестра](../assets/clients.json) проверяет файловый цикл CLI 1.7.4 для семи клиентов Linux, но не распознавание в открытых приложениях, хуки или запуск агентов.

**Удаление:** [отдельная процедура](remove-skills.md) защищает общий каталог, зависимости и AGENTS.md.
