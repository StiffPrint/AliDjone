# Передача новой сессии: АлиДжон · Лаборатория

## Где продолжать

- Единственная папка для изменений: `/Users/artem/Documents/ChatGPT/АлиДжон Store/AliDjone-lab`.
- Ветка: `experiment/control-room`.
- Новая лаборатория: http://127.0.0.1:5182, база data/laboratory.sqlite.
- Запуск: node scripts/lab-server.mjs или «Запустить лабораторию.command» в родительской папке.
- Доступы: outputs/lab-access.txt/json, приватно. Не выводить пароли в инструменты/логи.
- Подробности и границы: docs/LABORATORY.md.

## Что сохранено

Исходная версия с аналитикой35737e8 осталась в AliDjone-development и работает
отдельно на5180. Полная контрольная точка (Gitbundle, архив кода, SQLite,
локальные доступы, manifest+хеши) лежит в ../_backups/platform-2026-12-06T14-21-21-720Z.
Ссылка на неё также ../.last-platform-backup. Ничего из этой папки не публиковать.
Gitremote лаборатории указывает на локальную исходную папку, не GitHub: это
преднамеренная изоляция. Публикация текущей лабораторной версии отложена
до совместной проверки.

## Сделано

Переработан рабочий стол, группы навигации, быстрые действия и поиск Cmd/CtrlK;
сохранены кассы, деньги, сотрудники, закупка, склад, перемещения, пересчёт,
продажи, возвраты, аналитика и копии. Новый модуль ремонта: приёмка, клиент,
телефон, неисправность, мастер, этапы, согласованная смета, запчасти/FIFO,
внешние материалы, работа, оценка и фактическая стоимость, выдача/оплата.
Одна выдача — одна продажа и одно списание запчастей. Учитываются последующие
возвраты без отмены понесённых трудовых/внешних затрат. Стоимость скрыта от кассира.
Полные копии включают ремонты; схема2, миграция1→2 и восстановление старых копий.

Актуальные новые ремонты идут через Центральный: `create_request {intakeShop}` →
`dispatch` → `accept_workshop`; `shop=workshopShop=1`, custody
`intake/in_transit/workshop/customer`. Приём в точке1 сразу `workshop`.
Роль `technician`, строго shop1, предлагает смету; только admin/leader утверждает
`update {approved:true}`. Каждая отправка полей сметы снимает approved и возвращает
полную смету в awaiting_approval; in_progress/ready требуют нового утверждения.
Выдача и выплаты новых ремонтов относятся к Центральному. Origin видит заявку
и отправляет; мастер не видит финансы/FIFO-прибыль, не выдаёт, не платит и не отменяет.
Старые jobs без routing-полей сохраняют shop/history; legacy create только priv.
Не добавлять эти поля старым демо-заказам и не перепроводить их документы.

Dashboard: cash/inventory сейчас, sales/services/gross/profit за выбранный период.
В shops[] добавлены serviceSoldUnits/serviceReturnedUnits/netServiceUnits и суммы
serviceRevenue/serviceRefunds/netServiceRevenue; учёт не зависит от top20.
Gross=netRevenue-knownCost; общая маржа=общий gross/общая положительная netRevenue,
не average. Profit дополнительно вычитает expense/writeoff. Любая unknown cost
продажи/возврата даёт gross/profit null даже при signed unknownCostUnits=0.
Менеджеру/кассиру gross/margin/profit/knownCost не возвращаются.

Демонстрационные операции выполнены через реальный HTTP API только в новой базе:
11карточек товаров/услуг,3точки,4продажи (включая ремонт),1возврат,2перемещения
(частичное и в пути), денежный перевод, расход, инвентаризация,7ремонтов.
`node scripts/lab-audit.mjs` сверяет именно начальный демо-сценарий и финансовые
равенства. После ручных экспериментов итоговые суммы могут меняться — не обнуляйте
базу, чтобы снова получить цифры. История заполнения outputs/lab-audit.json.

Последующая доработка: контрастный фон, ясные направления перемещений,
входящие с опросом раз в15 секунд без перерисовки продажи, отдельный каталог
услуг с явным общим избранным posFavorite, поиск кассы под строкой с клавиатурой,
четыре шага ремонта и подбор запчастей. Нажатие «Ремонты» сбрасывает карточку
на доску. Новые и старые услуги без posFavorite не закреплены автоматически.
Перед доработкой дополнительный backup ../_backups/lab-before-usability-*.
Услуги также отделены в публичной проекции /api/state: складских полей
quantities/availability/balances[id] для service нет. Внутренние данные SQLite
и история не удаляются. На клиенте stockProducts() выбирает только товары;
productDetails(service) направляет на serviceDetails(), без остатков по точкам.
Поиск кассы возвращает позиции per productID, в том числе при совпадении части
серийника. Выбор телефона идёт через posPickUnit(): поиск доступного экземпляра,
исключение номеров корзины и прямое сканирование полного номера. Размеры кассы
и окна выбора увеличены; регрессия tests/pos-product-selection-browser.mjs.

Проверки: Node/Python, синтаксисJS и сборка;
браузеры platform,analytics,lab,repair,repair-usability,pos-improvements,
transfer-notifications,service-stock-separation на временных базах. Ранее также baseline и backup.
Скриншоты outputs/browser/pos-search-dropdown-*, repair-usability-*.
Новые целевые проверки: dashboard-metrics, central-workshop; браузеры
dashboard-browser (5185) и central-workshop-browser (5183), включая роли,
передачу, утверждение, центральные FIFO/кассу и сохранение старых ремонтов.
Финальная регрессия: 110/110 Node, 13/13 Python, все 15 браузерных сценариев,
lint и build прошли. Лаборатория перезапущена; все бизнес-таблицы побайтово
сверены по строкам с проверенной копией — без изменений. Создан локальный мастер
`lab-technician`; пароль только в outputs/lab-access.txt/json.
Итоговая контрольная точка: `../_backups/central-workshop-verified-2026-12-06T18-17-22.882Z/`.

## Ограничения и следующие решения

Запчасти оцениваются до выдачи, но пока не резервируются. Фактическое списание
проверяется при выдаче. Предоплаты/кредит/гарантийные переделки/зарплата/фискальная
касса/эквайринг не реализованы. Внешнее резервное хранилище не подключено.
Текущая работа — визуальный/операционный эксперимент; сначала получить обратную
связь пользователя, затем решать, что переносить в основную версию.

Не публиковать, не обновлять alijhone.store, не менять AliDjone-development,
не использовать старую рабочую базу для тестов. При необходимости восстановления
не запускать старый код со схемой1 поверх базы2. Сначала читай AGENTS и документацию.


## Текущее задание: аудит готовности и сохранности

Аудит и стратегия записаны в docs/PLATFORM-PROGRESS.md. Пользователь хочет сначала
совместную проверку, затем GitHub. Внешнее хранилище также выберет на ней.
Автоматические проверенные копии включены в lab: ../_backups/automatic/laboratory,
после committed changes30секунд, каждый час/при запуске;168 automatic snapshots.
Админка показывает состояние/ошибки/ручной запуск. Upload restore потоковый128МБ.
Связанный repair_payment оплачивает уже учтённые прямые затраты без двойной прибыли;
наличный customer_return больше не может увести cash в минус. Browser api сохраняет
pending operation key в sessionStorage до успеха (без payload/паролей), retry after
lost responses/reload безопасен. HTTP operating-cycle и браузерные сценарии
используют отдельные временные базы.

Production прежний44253d238c0bbe06b296b2b9393b3946265e4be2, health/CIok. В текущей среде
нетSSH/server2, фактическиеDATABASE_PATH/таймер/backupфайлы не проверены. Перед push
обязательно установить новый root-owned receiver, unit/timer и Nginx-лимиты изdeploy,
сверить фактическую базу и рабочий вход владельца. Старыйreceiver небезопасен для
schema1→2. Новый receiver стопаетсервис, root-onlysnapshot вdeployment-backups,
GUARD=/var/lib/alidjone/deployment.guard закрывает всеAPIкромеhealth. Health обязан
writeBlocked=true+revision до удаленияguard(commitpoint). До commit rollbackDB+code;
после открытия записи rollbackDB запрещён. Server production pinned canonical DB
/var/lib/alidjone/warehouse.sqlite и требуетсуществующийвалидныйфайл доStore/migration.
Никогда не запускайте старыйmain поверх schema2 без защищённого fallback.


## Последняя доработка: компактная касса

POS у admin/leader/manager и cashier использует `.pos-shell`: один заголовок
«Касса · точка», выбор точки администратора в шапке, bell в sidebar/mobileheader.
`pos-cart-lines` — отдельная область scroll/keyboard, `pos-checkout-panel` — оплата
под списком. `posViews` в памяти сохраняет payment/tender/scroll по user/role/shop
с проверкой draft ID; очищается на login/checkout/cancel. ResizeObserver учитывает
фактическую высоту шапки и баннера. Refresh игнорирует старый session/data snapshot;
после успешного staff POST busy снимается до штатного обновления.
Все15 браузерных сценариев, lint/build прошли, живой smoke admin/cashier read-only.
Контрольная точка: `../_backups/compact-pos-verified-2026-12-06T18-38-46.650Z/`.


## Последняя доработка: краткая главная · 7 декабря

В `home()` и `dashboardShop()` четыре блока cash/revenue/services/profit.
Показатели чеков/количества услуг встроены в соответствующую карточку через
`dashboardDetail()` и `[data-metric-count]`. Услуги — netServiceRevenue после возвратов и serviceSoldUnits
(«Оказано»), как и прежде. Profit называется «Доход», по-прежнему только для admin/leader.
Stock сохранён в footer `[data-shop-metric=stock]` без отдельного окна показателя.
Подробная аналитика и серверный финансовый отчёт сохранены.
Проверки этой доработки: dashboard-browser (карточки, суммы, роли, периоды,
переходы, размеры390/768/1440 и читаемость счётчиков), lab-browser, lint/build прошли.


Выбор области работы главной перенесён в `.dashboard-scope-row` внутри hero,
рядом с eyebrow. На home `.dashboard-shell` скрывает отдельную глобальную полосу
путём отсутствия `.shop-scope` в DOM; единственный `#shop-scope` находится внутри
`.dashboard-scope-control`. Смена точки — прежний selectShop(), период сохраняется.
Шапка home компактная60px; POS и селекторы других разделов сохраняют своё расположение.
Период главной — section.overview-period с постоянно видимым periodPicker, не details.
Проверены реальное переключение магазина, вчера/сегодня, диапазон и роли в dashboard-browser;
baselinebrowser также прошёл. Компактная шапка60px и поле16px/44px проверены на390/768/1440.


## Углублённая аналитика · 7 декабря

salesAnalytics() дополнен comparison.metrics, drivers (shop/brand union двух периодов)
и публичным byKind. Старые поля остаются. UI сравнивает существующие KPI и заменяет
таблицы точек/брендов на сравнение, добавляет одну структуру продаж. CSS отдельный:
public/analytics-depth.css, static route и index подключены. Node117/117 прошли;
браузер depth5194 добавлен в CI (всего16). Расчёт readonly, база/схема не меняются.
