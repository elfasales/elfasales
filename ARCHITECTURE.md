# Архитектура (статический аудит)

- bot/bot.js: Node.js, Telegram Bot API, HTTP API, PostgreSQL.
- bot/package.json: зависимость pg, команда запуска node bot.js.
- index.html: интерфейс Telegram Mini App, HTML/CSS/JavaScript.
- README.md: исходная документация репозитория.
- Frontend размещён на Vercel; backend и PostgreSQL — на Railway, по информации владельца.
- Исходная схема данных описывает products, orders и clients. Фактическая схема и содержимое production не проверены.

Статический анализ не подтверждает работоспособность конкретного деплоя. Проверка среды, логов и базы должна выполняться отдельно с разрешения владельца. Подробности безопасности не публикуются в публичном репозитории.
