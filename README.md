# MAK-155. Снимки до и после

Реальный интерфейс Elti из сцен `site/screens/main.tsx` с заглушкой Tauri в Chromium. Включено «Уменьшить движение». Подписи B4 показывают фактические `title` кнопок, поскольку системные подсказки не попадают в снимок страницы. В тесте поиска WebGL использован SwiftShader для работы WebGL в headless Chromium.

| Пункт | Сравнения |
| --- | --- |
| A7 | [Мониторинг хоста](A7-hosts.webp) |
| B3 | [Трансляция ввода и запись сеанса](B3-split.webp) |
| B4 | [Подсказки кнопок разделения](B4-shortcuts.webp) |
| D2 | [Сводка передач](D2-transfers.webp) |
| E2 | [Хосты](E2-hosts.webp), [окружения](E2-environments.webp), [сниппеты](E2-snippets.webp), [переходы в настройках](E2-navigation.webp) |
| F1 | [Таблица проброса](F1-forwards.webp), [длинные IPv6 и имя хоста](F1-long.webp) |
| G1 | [Подпись темы](G1-theme.webp), [инспектор ключа](G1-key.webp) |
| G2 | [Настройки хранилища](G2-vault.webp), [экран блокировки](G2-lock.webp) |
| G3 | [Форма SSH-хоста](G3-ssh-agent.webp) |
| Поиск в светлой теме | [DOM](find-dom.webp), [WebGL](find-webgl.webp) |
