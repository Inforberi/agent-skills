# Словарь Tailwind и сверка рендера

Для нового словаря Tailwind оставь семантические токены. В v4 сбрось лишние пространства имён, например `--color-*: initial`, внутри `@theme` и добавь нужные переменные. В v3 переопредели `theme.colors`, `boxShadow`, `blur` и `borderRadius`. Сохраняй действующий словарь и обратную совместимость при локальных правках. Для поиска градиентов, arbitrary values и больших теней используй `check-ui`. [Tailwind v4](https://tailwindcss.com/docs/theme) · [Tailwind v3](https://v3.tailwindcss.com/docs/theme)

Для согласованной сверки рендера используй установленный Playwright. Сравни `getComputedStyle` ключевых элементов со значениями контракта на нужных ширинах. Проверь загруженные шрифты, визуальные состояния, реальные данные и фокус. Для Computer Use соблюдай разрешения проекта.

В уже открытом тестовом маршруте подставь элемент и ожидаемое значение из `design.md`.

```ts
const size = await page.getByRole('main').evaluate(el => getComputedStyle(el).fontSize)
expect(size).toBe('16px')
```
