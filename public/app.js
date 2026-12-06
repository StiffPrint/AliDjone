"use strict";
const $ = (id) => document.getElementById(id),
  esc = (s) =>
    String(s ?? "").replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c],
    ),
  money = (n) => (n === null ? "?" : (n / 100).toLocaleString("ru-RU") + " ₽"),
  fmt = (t) => new Date(t).toLocaleString("ru-RU");
let session = null,
  data = null,
  tab = "home",
  filter = -1,
  search = "",
  currentDoc = null,
  users = [],
  busy = false,
  scanPending = 0;
let selectedShop = -1;
let selectedFrom = "", selectedTo = "";
const cashier = () => session?.user?.role === "cashier";
const technician = () => session?.user?.role === "technician";
let selectedDate = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/Moscow",
}).format(new Date());
const scopeShop = () => (priv() ? selectedShop : session.user.shop);
const inShop = (d) =>
  scopeShop() < 0 ||
  d.shop === scopeShop() ||
  (d.type === "transfer" && d.to === scopeShop());
function selectShop(shop, nextTab = tab) {
  if (scanPending || busy) return toast("Дождитесь сохранения");
  if (!priv() && shop !== session.user.shop)
    return toast("Доступна только ваша точка");
  selectedShop = shop;
  filter = shop;
  tab = nextTab;
  currentDoc = null;
  render();
}
function selectDate(value) {
  selectedDate = value; selectedFrom = selectedTo = "";
  render();
}
function reportURL() {
  const params = new URLSearchParams();
  if (scopeShop() >= 0) params.set("shop", scopeShop());
  if (selectedFrom || selectedTo) {if(selectedFrom)params.set("from",selectedFrom);if(selectedTo)params.set("to",selectedTo);}
  else if (selectedDate) params.set("date", selectedDate);
  return "/api/finance?" + params;
}
function setReportRange() {
 const from=$('report-from').value,to=$('report-to').value;
 if(from && to && from>to)return toast('Начало периода позже окончания');
 selectedFrom=from;selectedTo=to;selectedDate='';render();
}
function reportPeriodLabel() {return selectedFrom||selectedTo ? `${selectedFrom||'начала учёта'} — ${selectedTo||'сегодня'}` : selectedDate ? selectedDate : 'всё время';}
function periodPicker() {
  return `<div class="period-picker"><label>Дата (Москва)<input id="report-date" type="date" value="${esc(selectedDate)}" onchange="selectDate(this.value)"></label><button class="secondary" onclick="selectDate(new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Moscow'}).format(new Date()))">Сегодня</button><button class="secondary" onclick="selectDate('')">Всё время</button><label>С<input id="report-from" type="date" value="${esc(selectedFrom)}"></label><label>По<input id="report-to" type="date" value="${esc(selectedTo)}"></label><button class="secondary" onclick="setReportRange()">Показать период</button></div>`;
}
const types = {
  receipt: "Приёмка",
  transfer: "Перемещение",
  sale: "Продажа",
  customer_return: "Возврат покупателя",
  supplier_return: "Возврат поставщику",
  writeoff: "Списание",
  inventory: "Инвентаризация",
};
const statuses = {
  draft: "Черновик",
  posted: "Проведён",
  in_transit: "В пути",
  partial: "Частично принят",
  received: "Принят",
  cancelled: "Отменён",
};
const unitStatuses = {
  history: "В истории перемещения",
  available: "На складе",
  transit: "В пути",
  sold: "Продан",
  written_off: "Списан",
  supplier_return: "Возврат поставщику",
};
const roles = {
  admin: "Главный администратор",
  leader: "Руководитель",
  manager: "Менеджер",
  cashier: "Кассир точки",
  technician: "Мастер ремонта",
};
const priv = () => ["admin", "leader"].includes(session?.user?.role);
const canStore = (s) => priv() || session.user.shop === s;
const prod = (id) => data.products.find((p) => p.id === id);
const stockProducts = () => data.products.filter((p) => p.kind !== "service");
const doc = (id) => data.documents.find((d) => d.id === id);
const unit = (id) => data.units.find((u) => u.id === id);
const total = (p) => p.quantities.reduce((s, q) => s + q, 0);
let toastTimer;
const pendingBusinessRequests=new Map();
function toast(message) {
  $("toast").textContent = message;
  $("toast").className = "show";
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($("toast").className = ""), 4000);
}
async function api(path, body) {
  const requestSession = session;
  const bodyText=body?JSON.stringify(body):undefined;
  let pendingKey=null,operationKey=crypto.randomUUID();
  if(body&&['/api/action','/api/cash','/api/catalog/import','/api/repairs'].includes(path)) {
    const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode((requestSession?.user.id||'')+':'+path+':'+bodyText));
    pendingKey='alidjone.pending.'+[...new Uint8Array(bytes)].map(byte=>byte.toString(16).padStart(2,'0')).join('');
    try {operationKey=sessionStorage.getItem(pendingKey)||pendingBusinessRequests.get(pendingKey)||operationKey;sessionStorage.setItem(pendingKey,operationKey);}catch{operationKey=pendingBusinessRequests.get(pendingKey)||operationKey;}
    pendingBusinessRequests.set(pendingKey,operationKey);
  }
  const forgetPending=()=>{if(pendingKey){pendingBusinessRequests.delete(pendingKey);try{sessionStorage.removeItem(pendingKey);}catch{}}};
  const headers = body
    ? {
        "Content-Type": "application/json",
        "X-CSRF-Token": requestSession?.csrf || "",
        "Idempotency-Key": operationKey,
      }
    : {};
  for (let attempt = 0; attempt < 2; attempt++) {
    let r;
    try {
      r = await fetch(path, {
        method: body ? "POST" : "GET",
        headers,
        body: bodyText,
      });
    } catch (error) {
      if (!attempt) continue;
      throw Error(
        "Нет связи с сервером. Обновите данные перед повтором операции.",
      );
    }
    let d;
    try {
      d = await r.json();
    } catch {
      throw Error("Сервер не ответил. Проверьте состояние документа.");
    }
    if (!r.ok) {
      if (r.status === 503 && !attempt) continue;
      if (r.status === 401 && path !== "/api/login" && session === requestSession) {
        session = null;
        data = null;
        loginScreen();
      }
      throw Error(d.error || "Ошибка запроса");
    }
    forgetPending();return d;
  }
}
async function act(body, next) {
  if (busy) return;
  busy = true;
  document
    .querySelectorAll("[data-submit]")
    .forEach((b) => (b.disabled = true));
  try {
    const r = await api("/api/action", body);
    data = r.state;
    render();
    if (next) next(r.result);
    else toast("Сохранено");
  } catch (e) {
    toast(e.message);
  } finally {
    busy = false;
    document
      .querySelectorAll("[data-submit]")
      .forEach((b) => (b.disabled = false));
  }
}
function show(html, onSubmit) {
  if (scanPending) {
    toast("Дождитесь обработки сканирований");
    return;
  }
  if ($("dialog").open) $("dialog").close();
  $("form").innerHTML = html;
  const f = $("form").querySelector("form");
  if (f && onSubmit)
    f.onsubmit = (e) => {
      e.preventDefault();
      try {
        onSubmit(new FormData(f), f);
      } catch (error) {
        toast(error.message);
      }
    };
  $("dialog").showModal();
  // The dialog is already mounted. A delayed focus can steal typing from another
  // field or from the next dialog opened by a fast operation.
  $("form").querySelector("input:not([type=checkbox]),select")?.focus({preventScroll:true});
}
$("close-dialog").onclick = () => {
  if (scanPending || busy) return toast("Дождитесь сохранения");
  $("dialog").close();
};
$("dialog").addEventListener("cancel", (e) => {
  if (scanPending || busy) e.preventDefault();
});
function button(label, onclick, cls = "secondary") {
  return `<button class="${cls}" onclick="${onclick}">${label}</button>`;
}
function priceInput(n, label, value, unknown = false) {
  return `<label>${label}<input name="${n}" ${unknown ? 'inputmode="decimal"' : 'type="number" min="0" step="0.01" required'} value="${value === null ? (unknown ? "?" : "") : value / 100}"></label>`;
}
function price(f, key, unknown = false) {
  const raw = String(f.get(key)).trim();
  if (unknown && (raw === "" || raw === "?")) return null;
  if (!/^\d+(?:[.,]\d{1,2})?$/.test(raw))
    throw Error("Введите корректную цену");
  return Math.round(Number(raw.replace(",", ".")) * 100);
}
function storeOptions(selected, restrict = true) {
  return data.shops
    .map((s, i) =>
      !restrict || canStore(i)
        ? `<option value="${i}" ${selected === i ? "selected" : ""}>${esc(s)}</option>`
        : "",
    )
    .join("");
}
function loginScreen() {
  clearPosWorkspace();
  if(typeof clearDataSafety==='function')clearDataSafety();
  if(typeof clearServicesWorkspace==='function')clearServicesWorkspace();
  if ($("dialog")?.open) $("dialog").close();
  if ($("form")) $("form").innerHTML = "";
  if (typeof clearSalesAnalytics === "function") clearSalesAnalytics();
  if (typeof clearRepairsWorkspace === "function") clearRepairsWorkspace();
  if (typeof clearTransferNotifications === "function") clearTransferNotifications();
  $("app").innerHTML =
    `<div class="login-wrap"><div class="login-card"><div class="brand"><span class="brand-icon">А</span><div>АлиДжон<span>STORE / СКЛАД</span></div></div><h1>Вход в склад</h1><p>Продажи, остатки и касса трёх магазинов.</p><form id="login-form"><label>Логин<input placeholder="Например, продавец1" name="login" type="text" autocomplete="username" required maxlength="200"></label><label>Пароль<input name="password" type="password" autocomplete="current-password" required maxlength="200"></label><p id="login-error" role="alert" class="error" hidden></p><button class="primary full" type="submit">Войти →</button></form><p class="hint">Доступ выдаёт администратор склада.</p></div></div>`;
  const recoveryLogin = new URLSearchParams(location.search).get('login');
  if (recoveryLogin && recoveryLogin.length <= 200) {
    $("login-form").elements.login.value = recoveryLogin;
    history.replaceState(null, '', location.pathname);
  }
  $("login-form").onsubmit = async (e) => {
    e.preventDefault();
    const f = e.currentTarget,
      button = f.querySelector("button");
    button.disabled = true;
    try {
      const values = new FormData(f);
      session = await api("/api/login", {
        login: values.get("login"),
        password: values.get("password"),
      });
      data = await api("/api/state");
      render();
    } catch (error) {
      $("login-error").hidden = false;
      $("login-error").textContent = error.message;
    } finally {
      button.disabled = false;
    }
  };
}
async function logout() {
  if (scanPending || busy) return toast("Дождитесь сохранения");
  try {
    await api("/api/logout", {});
    session = null;
    data = null;
    currentDoc = null;
    tab = "home";
    selectedShop = -1;
    $("dialog").close();
    loginScreen();
  } catch (error) {
    toast(error.message);
  }
}
function changePassword() {
  show(
    `<h2>Изменить пароль</h2><form><label>Текущий пароль<input name="current" type="password" autocomplete="current-password" required></label><label>Новый пароль<input name="password" type="password" autocomplete="new-password" minlength="6" maxlength="200" required></label><p>Не менее 6 символов. После изменения войдите снова.</p><button class="primary full" type="submit" data-submit>Изменить пароль</button></form>`,
    async (f) => {
      if (busy) return;
      busy = true;
      try {
        await api("/api/password", {
          current: f.get("current"),
          password: f.get("password"),
        });
        $("dialog").close();
        session = null;
        data = null;
        loginScreen();
        toast("Пароль изменён. Войдите снова");
      } catch (error) {
        toast(error.message);
      } finally {
        busy = false;
      }
    },
  );
}

function go(value) {
  if (scanPending||busy) return toast("Дождитесь сохранения");
  if(value === "repairs" && typeof repairsGoHome === "function") repairsGoHome();
  tab = value;
  currentDoc = null;
  docFilter = "all";
  render();
  if(value==='pos'||(value==='home'&&cashier())){window.scrollTo({top:0,behavior:'instant'});posMeasureCart();}
}
function workspaceNav() {
 if(technician())return [['repairs','⌁','Мастерская','Рабочая зона']];
 const nav = cashier() ? [
  ['home','▧','Касса точки','Рабочая зона'],['repairs','⌁','Ремонты','Рабочая зона'],
  ['products','▣','Мой склад','Товар и движение'],['availability','⌕','Другие точки','Товар и движение'],['transfer','⇄','Перемещения','Товар и движение'],['sale','↗','Продажи','Товар и движение']
 ] : [
  ['home','⌂','Главная','Рабочая зона'],['pos','▧','Продать','Рабочая зона'],['repairs','⌁','Ремонты','Рабочая зона'],
  ['products','▣','Товары','Товар и движение'],['receipt','↓','Приёмка','Товар и движение'],['transfer','⇄','Перемещения','Товар и движение'],['availability','⌕','Наличие по точкам','Товар и движение'],
  ...(priv()?[['inventory','✓','Инвентаризация','Товар и движение']]:[]),['sale','↗','Продажи','Товар и движение'],['operations','⋯','Другие операции','Товар и движение']
 ];
 nav.push(['services','⌁','Услуги','Рабочая зона']);
 nav.push(['analytics','▤','Аналитика продаж','Результат'],['finance','₽',priv()?'Финансы и касса':'Касса','Результат']);
 if(session.user.role==='admin')nav.push(['users','♙','Сотрудники','Управление'],['admin','⚙','Администрирование','Управление']);
 return nav;
}
function render() {
 if(!data)return;
 posRememberView();
 posLayoutObserver?.disconnect();
 session.user=data.user;
 if(technician())return typeof workshopShell==='function'?workshopShell():$('app').innerHTML='<div class="empty">Загружаем мастерскую…</div>';
 if(tab==='pos' && scopeShop()<0){selectedShop=0;filter=0;}
 const nav=workspaceNav(),active=['returns','writeoff','audit'].includes(tab)?'operations':tab;
 let lastGroup='';
 const navigation=nav.map(([value,icon,label,group])=>{
  const heading=lastGroup===group?'':`<div class="navlabel">${group}</div>`;lastGroup=group;
  return heading+`<button class="nav ${active===value?'active':''}" onclick="go('${value}')"><span class="nav-icon">${icon}</span><span class="nav-text">${label}</span>${value==='transfer'&&incoming().length?'<span class="nav-count">'+incoming().length+'</span>':''}</button>`;
 }).join('');
 const scopeLabel=scopeShop()<0?'Все магазины':data.shops[scopeShop()],isPos=tab==='pos'||(tab==='home'&&cashier());
 const shopOptions=data.shops.map((name,index)=>canStore(index)?`<option value="${index}" ${scopeShop()===index?'selected':''}>Магазин ${index+1} · ${esc(name)}</option>`:'').join('');
 const posHeader=isPos?`<div class="workspace-breadcrumb"><span class="lab-tag">LAB</span><h1>Касса · ${esc(scopeLabel)}</h1></div>${priv()?`<label class="pos-shop-switch">Точка<select id="shop-scope" onchange="selectShop(Number(this.value))">${shopOptions}</select></label>`:''}`:'';
 $('app').innerHTML=`<div class="shell lab-shell ${isPos?'pos-shell':''}"><aside><div class="brand"><span class="brand-icon">А</span><div>АлиДжон<span>CONTROL ROOM</span></div></div><div class="workspace-caption"><i></i> Единое рабочее пространство</div>${isPos?'<div id="transfer-notification-sidebar" class="sidebar-transfer-notification"></div>':''}<div class="nav-scroll">${navigation}<div class="navlabel locations">Быстро к точке</div>${data.shops.map((name,index)=>canStore(index)?`<button class="nav store-nav ${scopeShop()===index?'selected-store':''}" onclick="selectShop(${index},'home')"><span class="store-number">0${index+1}</span><span class="nav-text">${esc(name)}</span><span class="store-stock">${stockProducts().reduce((n,p)=>n+p.quantities[index],0)}</span></button>`:'').join('')}</div><div class="aside-bottom"><span class="user-avatar">${esc(session.user.name[0])}</span><div class="user-identity"><div class="user-name">${esc(session.user.name)}</div><small>${roles[session.user.role]}</small></div><button class="user-settings" onclick="accountMenu()" aria-label="Настройки аккаунта">⋯</button><button class="user-settings user-logout" onclick="logout()" aria-label="Выйти из аккаунта" title="Выйти из аккаунта">⤴</button></div></aside><main><header class="workspace-header">${isPos?posHeader:`<div class="workspace-breadcrumb"><span class="lab-tag">LAB</span><span>АлиДжон <span class="breadcrumb-divider">/</span> <b>${nav.find(item=>item[0]===active)?.[2]||'Документ'}</b></span></div>`}<div class="header-actions"><span id="transfer-notification-bell"></span>${isPos?`<button type="button" class="pos-sections-control secondary" onclick="workspaceLauncher()" aria-label="Разделы">☰</button><button type="button" class="secondary pos-report-link" onclick="go('finance')">Отчёт и наличные</button>`:''}<button class="command-trigger" onclick="workspaceLauncher()"><span>⌕</span> Найти или сделать <kbd>⌘ K</kbd></button><button class="refresh-control" onclick="refresh()" aria-label="Обновить данные">↻</button></div></header><div class="lab-notice"><span><i></i> Лаборатория · тестовые данные</span><small>Можно пробовать. Рабочий сайт и его база отдельно.</small></div><div class="mobile-nav">${nav.map(([value,_,name])=>button(name,`go('${value}')`,active===value?'primary':'secondary')).join('')}<button class="secondary" onclick="workspaceLauncher()">Быстрое действие</button><button class="secondary" onclick="accountMenu()">Аккаунт</button></div>${isPos?'':`<div class="shop-scope"><div class="scope-context"><span>Область работы</span><b>${esc(scopeLabel)}</b></div><label>Магазин<select id="shop-scope" onchange="selectShop(Number(this.value))">${priv()?`<option value="-1" ${scopeShop()<0?'selected':''}>Все магазины</option>`:''}${data.shops.map((name,index)=>canStore(index)?`<option value="${index}" ${scopeShop()===index?'selected':''}>Магазин ${index+1} · ${esc(name)}</option>`:'').join('')}</select></label><span class="scope-date">${new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',day:'numeric',month:'long',weekday:'short'}).format(new Date())}</span></div>`}<div id="transfer-notification-banner"></div><section class="content" id="content"></section></main></div>`;
 if(tab==='home')cashier()?posScreen():home();
 else if(tab==='pos')posScreen();
 else if(tab==='repairs')typeof repairsScreen==='function'?repairsScreen():$('content').innerHTML='<div class="panel small-empty">Модуль ремонта подключается…</div>';
 else if(tab==='admin')adminHome();
 else if(tab==='operations')operationsHome();
 else if(tab==='analytics')salesAnalyticsScreen();
 else if(tab==='finance')financeScreen();
 else if(tab==='availability')availabilityScreen();
 else if(tab==='products')products();
 else if(tab==='services')servicesScreen();
 else if(tab==='inventory')inventoryScreen();
 else if(tab==='users')userList();
 else if(tab==='audit')auditScreen();
 else if(currentDoc)documentScreen(currentDoc);
 else documents();
 if(typeof transferNotificationsMount === "function")transferNotificationsMount();
}
function accountMenu() {
 show(`<h2>Ваше рабочее место</h2><p>${esc(session.user.name)} · ${roles[session.user.role]}</p><div class="account-actions"><button class="secondary" onclick="$('dialog').close();changePassword()">Изменить пароль</button><button class="primary" onclick="$('dialog').close();logout()">Выйти из аккаунта</button></div>`);
}
function workspaceLauncher() {
 if(!session?.user)return;
 show(`<div class="launcher-title"><span class="eyebrow">БЫСТРЫЙ ПЕРЕХОД</span><h2>Что нужно сделать?</h2></div><label class="launcher-search"><input id="workspace-search" type="search" placeholder="Продать, ремонт, приёмка или название товара" autocomplete="off" oninput="workspaceLauncherResults(this.value)"></label><div id="workspace-results"></div>`);
 workspaceLauncherResults('');
 $('workspace-search').focus();
}
function workspaceLaunch(tabName) {$('dialog').close();go(tabName);}
function workspaceLauncherResults(query) {
 const q=String(query||'').trim().toLowerCase();
 const nav=workspaceNav().filter(item=>!q||item[2].toLowerCase().includes(q));
 const products=!technician()&&q?catalogMatches(data.products,q).slice(0,6):[];
 $('workspace-results').innerHTML=`${nav.length?'<div class="launcher-category">Разделы и действия</div>':''}${nav.map(([value,icon,label])=>`<button class="launcher-row" onclick="workspaceLaunch('${value}')"><span>${icon}</span><b>${label}</b><small>Открыть →</small></button>`).join('')}${products.length?'<div class="launcher-category">Товары и услуги</div>':''}${products.map(p=>`<button class="launcher-row" onclick="$('dialog').close();go('${p.kind==='service'?'services':'products'}');productDetails('${p.id}')"><span>${p.kind==='service'?'⌁':'▣'}</span><b>${esc(positionLabel(p))}</b><small>${esc(p.barcode)}</small></button>`).join('')}${!nav.length&&!products.length?'<div class="quiet-empty"><b>Не нашли совпадений</b><p>Попробуйте название раздела, товара или штрихкод.</p></div>':''}`;
}
document.addEventListener('keydown',event=>{if((event.metaKey||event.ctrlKey)&&event.key.toLowerCase()==='k'&&session?.user){event.preventDefault();workspaceLauncher();}});

async function refresh() {
  if(busy||scanPending)return toast("Дождитесь сохранения");
  const owner=session,previous=data;
  try {
    const latest=await api("/api/state");
    if(owner!==session||previous!==data||busy||scanPending)return;
    data=latest;
    render();
    toast("Данные обновлены");
  } catch (e) {
    if(owner===session)toast(e.message);
  }
}
function products() {
  filter = scopeShop();
  const count = stockProducts().reduce(
      (s, p) => s + (filter < 0 ? total(p) : p.quantities[filter]),
      0,
    ),
    transit =
      data.units.filter(
        (u) =>
          u.status === "transit" &&
          data.documents.some((d) => d.id === u.transfer && inShop(d)),
      ).length +
      data.documents
        .filter(
          (d) =>
            d.type === "transfer" &&
            inShop(d) &&
            ["in_transit", "partial"].includes(d.status),
        )
        .reduce(
          (s, d) =>
            s +
            d.lines
              .filter((l) => prod(l.product)?.kind === "other")
              .reduce((a, l) => a + l.quantity - (l.accepted || 0), 0),
          0,
        );
  $("content").innerHTML =
    `<div class="heading"><div><div class="eyebrow">КАТАЛОГ И ОСТАТКИ</div><h1>Товары на складе</h1><p>Позиции, экземпляры и движение между магазинами.</p></div>${priv() ? button("＋ Создать позицию", "editProduct()", "primary") : ""}</div><div class="catalog-summary"><span><b>${stockProducts().length}</b> позиций</span><span><b>${count}</b> единиц на складе</span><span><b>${transit}</b> единиц в пути</span></div><div class="panel"><div class="toolbar"><div class="tabs">${["Все магазины", ...data.shops].map((n, i) => ((i === 0 ? priv() : canStore(i - 1)) ? `<button class="${filter === i - 1 ? "selected" : ""}" onclick="selectShop(${i - 1},'products')">${esc(n)}</button>` : "")).join("")}</div>${button("↓ Остатки CSV", "exportCSV()", "export")}${priv() ? button("↑ Импорт каталога", "catalogImportDialog()", "export") + button("↓ Каталог CSV", "exportCatalogCSV()", "export") : ""}</div><div class="filters"><label class="search"><input id="search" value="${esc(search)}" placeholder="Название, штрих-код или серийный номер" oninput="search=this.value;productRows()"></label></div><div id="product-rows"></div></div><footer>Создание позиции не меняет остаток<span>Товар появляется после проведения приёмки</span></footer>`;
  productRows();
}
let availabilityQuery = "";
function availabilityScreen() {
  $("content").innerHTML = `<div class="heading"><h1>Наличие по точкам</h1></div><div class="panel"><div class="filters availability-filters"><label>Модель или штрих-код<input id="availability-search" value="${esc(availabilityQuery)}" oninput="availabilityQuery=this.value;availabilityRows()"></label>${specFilters()}</div><div id="availability-rows"></div></div>`;
  availabilityRows();
}
function availabilityRows() {
  const rows = catalogMatches(stockProducts(), availabilityQuery).filter(p =>
    phoneFilters.every(([key]) => !catalogSpecs[key] || specKey(p,key) === catalogSpecs[key]));
  $("availability-rows").innerHTML = rows.length ? `<div class="table-wrap"><table><thead><tr><th>Комплектация</th>${data.shops.map(shop=>`<th>${esc(shop)}</th>`).join("")}<th>В пути</th></tr></thead><tbody>${rows.map(p=>`<tr><td><b>${esc(positionLabel(p))}</b><small>${esc(specSummary(p) || p.barcode)}</small></td>${p.availability.shops.map(n=>`<td>${n}</td>`).join("")}<td>${p.availability.transit}</td></tr>`).join("")}</tbody></table></div>` : '<div class="empty">По этим параметрам товаров нет</div>';
}
function productRows() {
  const q = search.toLowerCase(),
    rows = stockProducts().filter(
      (p) =>
        (filter < 0 || p.quantities[filter] > 0) &&
        [
          positionLabel(p),
          p.sku, p.brand, p.barcode,
          ...data.units.filter((u) => u.product === p.id).map((u) => u.serial),
        ]
          .join(" ")
          .toLowerCase()
          .includes(q),
    );
  $("product-rows").innerHTML = rows.length
    ? `<div class="table-wrap"><table><thead><tr><th>ПОЗИЦИЯ</th><th>ШТРИХ-КОД</th><th>ОСТАТОК</th>${priv() ? "<th>ЗАКУПКА / ШТ.</th>" : ""}<th>ПРОДАЖА / ШТ.</th><th></th></tr></thead><tbody>${rows.map((p) => `<tr><td><button class="item-title" onclick="productDetails('${p.id}')">${esc(positionLabel(p))}</button><small>${productType(p)}</small></td><td class="codes">${esc(p.barcode)}</td><td><b>${filter < 0 ? total(p) : p.quantities[filter]} шт.</b><small>${p.availability.shops.map((n, i) => esc(data.shops[i]) + ": " + n).join(" · ")}</small></td>${priv() ? `<td>${money(p.buy)}</td>` : ""}<td>${money(p.sell)}</td><td>${button("Открыть", `productDetails('${p.id}')`)}</td></tr>`).join("")}</tbody></table></div>`
    : `<div class="empty"><h2>${stockProducts().length ? "Позиции не найдены" : "Создайте первую позицию"}</h2><p>После создания добавьте её в приёмку и внесите товары.</p>${priv() ? button("＋ Создать позицию", "editProduct()", "primary") : ""}</div>`;
}
const phoneFilters=[
 ['color','Цвет'],
 ['storageGb','Встроенная память'],
 ['ramGb','ОЗУ'],
];
const catalogSpecs={color:'',storageGb:'',ramGb:''};
const colorKey=value=>(value||'').toLowerCase().replace(/ё/g,'е');
const specKey=(product,key)=>key==='color'?colorKey(product.color):String(product[key]??'');
const specSummary=product=>[product.color,product.storageGb&&product.storageGb+' ГБ памяти',product.ramGb&&product.ramGb+' ГБ ОЗУ'].filter(Boolean).join(' · ');
const positionLabel=product=>[product.brand,product.name,specSummary(product)].filter(Boolean).join(' · ');

function specFilters(){
 const phones=data.products.filter(product=>product.kind==='phone');
 return phoneFilters.map(([key,label])=>{
  const values=new Map();
  for(const phone of phones){
   const value=specKey(phone,key);
   if(value&&!values.has(value))values.set(value,key==='color'?phone.color:value+' ГБ');
  }
  const sorted=[...values].sort(([a,labelA],[b,labelB])=>key==='color'?labelA.localeCompare(labelB,'ru'):Number(a)-Number(b));
  const options=sorted.map(([value,name])=>`<option value="${esc(value)}" ${catalogSpecs[key]===value?'selected':''}>${esc(name)}</option>`).join('');
  return `<label>${label}<select aria-label="${label}" onchange="catalogSpecs.${key}=this.value;availabilityRows()"><option value="">Все</option>${options}</select></label>`;
 }).join('');
}

function memoryOptions(values,selected){
 const options=[...values];
 if(selected&&!options.includes(selected))options.push(selected);
 return '<option value="">Не указано</option>'+options.sort((a,b)=>a-b).map(value=>
  `<option value="${value}" ${selected===value?'selected':''}>${value===1024?'1 ТБ':value+' ГБ'}</option>`
 ).join('');
}

function productColorOptions(selected){
 const colors=new Map();
 for(const color of ['Чёрный','Белый','Серый','Серебристый','Золотой','Синий','Голубой','Зелёный','Красный','Розовый','Фиолетовый',...data.products.map(item=>item.color),selected]){
  if(color)colors.set(colorKey(color),color);
 }
 return '<option value="">Не указан</option>'+[...colors].sort((a,b)=>a[1].localeCompare(b[1],'ru')).map(([key,color])=>
  `<option value="${esc(color)}" ${key===colorKey(selected)?'selected':''}>${esc(color)}</option>`
 ).join('');
}

function addProductColor(panel){
 const input=panel.querySelector('input');
 const color=input.value.trim().replace(/\s+/g,' ');
 if(!color)return input.focus();
 if(color.length>60)return toast('Название цвета — до 60 символов');
 const select=panel.closest('form').querySelector('[name=color]');
 const existing=[...select.options].find(option=>colorKey(option.value)===colorKey(color));
 if(existing)select.value=existing.value;
 else{
  const option=document.createElement('option');
  option.value=color;
  option.textContent=color;
  select.append(option);
  select.value=color;
 }
 input.value='';
 panel.hidden=true;
 select.focus();
}

const productType = p => ({phone:'Телефон',other:'Аксессуар',service:'Услуга'}[p.kind] || 'Товар');
function editProduct(id, returnDoc, defaultKind="phone") {
 const p=prod(id)||{name:'',brand:'',sku:'',barcode:'',kind:defaultKind,buy:null,sell:0,posFavorite:false};
 show(`<h2>${p.kind==='service'?(id?'Карточка услуги':'Новая услуга'):(id?'Карточка позиции':'Новая позиция')}</h2><p>${p.kind==='service'?'Укажите название, код и цену услуги.':'Для каждого цвета и объёма памяти создавайте отдельную комплектацию.'}</p><form>
 <div class="grid2"><label>Бренд<input name="brand" maxlength="100" value="${esc(p.brand)}" placeholder="Например, Samsung"></label><label>Модель / наименование<input name="name" required maxlength="200" value="${esc(p.name)}" placeholder="Например, Galaxy A55"></label></div>
 <label>Тип<select name="kind" onchange="this.form.querySelector('[data-phone-specs]').hidden=this.value!=='phone';this.form.querySelector('[data-service-specs]').hidden=this.value!=='service';this.form.querySelectorAll('[data-stock-price]').forEach(node=>node.hidden=this.value==='service')"><option value="phone" ${p.kind==='phone'?'selected':''}>Телефон — серийные номера</option><option value="other" ${p.kind==='other'?'selected':''}>Аксессуар — количество</option><option value="service" ${p.kind==='service'?'selected':''}>Услуга — без складского остатка</option></select></label>
 <div class="grid2"><label>Артикул<input name="sku" maxlength="100" value="${esc(p.sku)}"></label><label>Штрихкод / код услуги<input name="barcode" required maxlength="100" value="${esc(p.barcode)}"></label></div>
 <div data-phone-specs ${p.kind==='phone'?'':'hidden'}><label>Цвет<select name="color">${productColorOptions(p.color)}</select></label><button class="secondary" type="button" onclick="this.nextElementSibling.hidden=false;this.nextElementSibling.querySelector('input').focus()">＋ Добавить цвет</button><div class="new-product-color" hidden><label>Новый цвет<input maxlength="60" placeholder="Название цвета" onkeydown="if(event.key==='Enter'){event.preventDefault();addProductColor(this.closest('.new-product-color'))}"></label><button class="secondary" type="button" onclick="addProductColor(this.parentElement)">Добавить</button></div><div class="grid2"><label>Встроенная память<select name="storageGb">${memoryOptions([16,32,64,128,256,512,1024],p.storageGb)}</select></label><label>ОЗУ<select name="ramGb">${memoryOptions([2,3,4,6,8,12,16],p.ramGb)}</select></label></div></div>
 <div data-service-specs ${p.kind==='service'?'':'hidden'}><label class="service-favorite-field"><input name="posFavorite" type="checkbox" ${p.posFavorite===true?'checked':''}> Показывать быстрой кнопкой в кассе</label><p class="hint">Все услуги доступны через поиск. Здесь выбираются только часто используемые.</p></div>
 <div class="grid2">${priceInput('sell',p.kind==='service'?'Цена услуги, ₽':'Розничная цена, ₽',p.sell)}<div data-stock-price ${p.kind==='service'?'hidden':''}>${priceInput('buy','Ориентировочная закупка, ₽',p.buy,true)}</div></div><p class="hint" data-stock-price ${p.kind==='service'?'hidden':''}>Ориентировочная закупка — справочная. Фактическую стоимость указывайте в каждой приёмке.</p><button type="submit" class="primary full" data-submit>Сохранить позицию</button></form>`,(f,form)=>{
 try {
  const panel=form.querySelector('.new-product-color');if(panel&&!panel.hidden&&panel.querySelector('input').value.trim()){addProductColor(panel);f=new FormData(form);}
  const body={id,brand:f.get('brand'),name:f.get('name'),sku:f.get('sku'),barcode:f.get('barcode'),kind:f.get('kind'),sell:price(f,'sell'),buy:price(f,'buy',true)};
  if(body.kind==='service')body.posFavorite=f.get('posFavorite')==='on';
  if(body.kind==='phone')Object.assign(body,{color:f.get('color'),storageGb:f.get('storageGb')?Number(f.get('storageGb')):null,ramGb:f.get('ramGb')?Number(f.get('ramGb')):null});
  act({action:'product',product:body},saved=>{$('dialog').close();toast('Позиция сохранена');if(returnDoc)addLine(returnDoc,saved);else if(tab==='services')servicesScreen();else productDetails(saved);});
 }catch(error){toast(error.message);}
 });
}
function productDetails(id) {
  if (prod(id)?.kind === "service") return serviceDetails(id);
  const p = prod(id),
    units = data.units.filter((u) => u.product === id),
    docs = data.documents.filter((d) => d.lines.some((l) => l.product === id));
  show(
    `<h2>${esc(positionLabel(p))}</h2><p>${esc(p.barcode)} · ${productType(p)}</p><div class="card-actions">${priv() ? button("Изменить карточку", `editProduct('${id}')`) : ""}${p.kind!=="service" && !cashier() ? button("Создать приёмку", `$('dialog').close();newDocument('receipt','${id}')`, "primary") : ""}</div><div class="balance-cards">${data.shops.map((n, i) => `<div><small>${esc(n)}</small><b>${p.availability.shops[i]} шт.</b></div>`).join("")}</div>${units.length ? `<h3>Экземпляры и серийные номера</h3><div class="serial-list">${units.map((u) => `<div class="serial-row"><button class="item-title codes" onclick="serialHistory('${u.id}')">${esc(u.serial)}</button><span>${unitStatuses[u.status]}${u.shop !== null ? " · " + esc(data.shops[u.shop]) : ""}</span></div>`).join("")}</div>` : ""}${p.kind === "phone" ? data.shops.map((name, i) => (data.balances[id][i] > 0 && canStore(i) ? `<div class="notice">${esc(name)}: ${data.balances[id][i]} телефонов из прежней базы без серийников. ${button("Указать номера", `attachLegacy('${id}',${i})`)}</div>` : "")).join("") : ""}<h3>Документы по позиции</h3>${
      docs.length
        ? docs
            .slice()
            .reverse()
            .map(
              (d) =>
                `<button class="doc-link" onclick="$('dialog').close();openDoc('${d.id}')">${d.opening ? "Начальные остатки" : types[d.type]} №${d.number} <span>${statuses[d.status]} · ${fmt(d.created)}</span></button>`,
            )
            .join("")
        : "<p>Операций пока нет.</p>"
    }`,
  );
}
let docFilter = "all";
function documents() {
  const all = data.documents
      .filter(inShop)
      .filter((d) =>
        tab === "returns"
          ? ["customer_return", "supplier_return"].includes(d.type)
          : d.type === tab,
      )
      .slice()
      .reverse(),
    rows = all.filter(
      (d) =>
        docFilter === "all" ||
        (docFilter === "draft"
          ? d.status === "draft"
          : docFilter === "pending"
            ? ["in_transit", "partial"].includes(d.status)
            : ["posted", "received"].includes(d.status)),
    );
  const kind = tab === "returns" ? "customer_return" : tab;
  $("content").innerHTML =
    `<div class="heading"><div><div class="eyebrow">ДОКУМЕНТЫ</div><h1>${{ receipt: "Приёмка товара", transfer: "Перемещения", sale: "Продажи", returns: "Возвраты", writeoff: "Списания" }[tab]}</h1><p>${tab === "transfer" ? "Отправьте из одного магазина. Подтвердите получение в другом." : "Добавьте товары, проверьте данные и подтвердите операцию."}</p></div>${button({ receipt: "＋ Новая приёмка", transfer: "＋ Переместить товар", sale: "＋ Новая продажа", returns: "＋ Возврат покупателя", writeoff: "＋ Новое списание" }[tab], `newDocument('${kind}')`, "primary")}</div>${tab === "receipt" ? '<div class="document-actions">' + button("＋ Начальные остатки", "newDocument('receipt',null,true)") + '</div>' : ""}${tab === "returns" ? '<div class="document-actions">' + button("Возврат поставщику", "newDocument('supplier_return')") + "</div>" : ""}<div class="panel doc-panel"><div class="toolbar"><div class="tabs">${[["all", "Все"], ["draft", "Черновики"], ...(tab === "transfer" ? [["pending", "Ждут приёмки"]] : []), ["done", "Завершённые"]].map(([k, n]) => `<button class="${docFilter === k ? "selected" : ""}" onclick="docFilter='${k}';documents()">${n} <small>${all.filter((d) => k === "all" || (k === "draft" ? d.status === "draft" : k === "pending" ? ["in_transit", "partial"].includes(d.status) : ["posted", "received"].includes(d.status))).length}</small></button>`).join("")}</div></div>${rows.length ? rows.map((d) => docRow(d)).join("") : '<div class="empty"><div class="empty-symbol">' + (all.length ? "⌕" : "▤") + "</div><h2>" + (all.length ? "Здесь пока нет документов" : "Начните с первого документа") + "</h2><p>" + (all.length ? "Выберите другой статус." : "Создайте документ и добавьте товарные позиции.") + "</p></div>"}</div>`;
}

function newDocument(kind, presetProduct, opening = false) {
  const sales = data.documents.filter(
    (d) =>
      d.type === "sale" &&
      d.status === "posted" &&
      canStore(d.shop) &&
      inShop(d),
  );
  show(
    `<h2>${opening ? "Начальные остатки" : types[kind]}</h2><form><label>${kind === "transfer" ? "Откуда" : "Магазин"}<select name="shop">${storeOptions(scopeShop() >= 0 ? scopeShop() : 0)}</select></label>${kind === "transfer" ? `<label>Куда<select name="to">${storeOptions(((scopeShop() >= 0 ? scopeShop() : 0) + 1) % 3, false)}</select></label>` : ""}${kind === "sale" ? '<label>Оплата<select name="payment"><option value="cash">Наличные</option><option value="card">Карта / безналичные</option></select></label>' : ""}${kind === "customer_return" ? `<label>Исходная продажа<select name="sale" required><option value="">Выберите продажу</option>${sales.map((d) => `<option value="${d.id}">№${d.number} · ${esc(data.shops[d.shop])} · ${fmt(d.created)}</option>`).join("")}</select></label>` : ""}${["writeoff", "supplier_return"].includes(kind) ? '<label>Причина<textarea name="reason" required maxlength="1000" rows="3"></textarea></label>' : ""}<button class="primary full" data-submit type="submit">Создать черновик</button></form>`,
    (f) =>
      act(
        {
          action: "create",
          type: kind,
          opening,
          shop: Number(f.get("shop")),
          to: f.has("to") ? Number(f.get("to")) : null,
          sale: f.get("sale"),
          reason: f.get("reason") || "",
          payment: f.get("payment"),
        },
        (id) => {
          $("dialog").close();
          openDoc(id);
          if (presetProduct) addLine(id, presetProduct);
        },
      ),
  );
}
function openDoc(id) {
  const d = doc(id);
  tab = ["customer_return", "supplier_return"].includes(d.type)
    ? "returns"
    : d.type;
  currentDoc = id;
  render();
}
function documentScreen(id) {
  const d = doc(id),
    editable = d.status === "draft" && canStore(d.shop),
    receivable =
      d.type === "transfer" &&
      ["in_transit", "partial"].includes(d.status) &&
      canStore(d.to);
  $("content").innerHTML =
    `<div class="heading"><div><button class="export" onclick="currentDoc=null;render()">← К списку</button><h1>${d.opening ? "Начальные остатки" : types[d.type]} №${d.number}</h1><p>${esc(data.shops[d.shop])}${d.to !== null ? " → " + esc(data.shops[d.to]) : ""} · ${esc(d.actor)} · ${fmt(d.created)}</p></div><span class="status ${d.status}">${statuses[d.status]}</span></div>${d.type==='transfer'?transferDirection(d):''}<div class="document-actions">${editable ? button("＋ Добавить позицию", `addLine('${id}')`, "primary") + button(d.type === "transfer" ? "Отправить товар" : "Провести документ", `postDocument('${id}')`, "primary") + button("Отменить черновик", `cancelDoc('${id}')`) : ""}${receivable ? button("Подтвердить получение", `receive('${id}')`, "primary") : ""}</div>${editable && ["sale", "writeoff", "supplier_return", "transfer"].includes(d.type) ? `<form id="outgoing-serial" class="serial-entry panel"><label>Серийный номер телефона<input name="serial" id="outgoing-serial-input" maxlength="100" required autocomplete="off" placeholder="Введите серийный номер и нажмите Enter"></label><button type="submit" class="primary" data-submit>Добавить по номеру</button><p class="hint">Телефон должен быть на складе выбранной точки. Аксессуары добавляются кнопкой «Добавить позицию».</p></form>` : ""}${d.type === "receipt" && editable ? '<div class="notice">Добавьте позицию → сканируйте её серийные номера → переходите к следующей позиции. На склад товар попадёт после проведения приёмки.</div>' : ""}${d.reason ? `<div class="notice">Причина: ${esc(d.reason)}</div>` : ""}<div class="panel">${
      d.lines.length
        ? d.lines
            .map((l) => {
              const p = prod(l.product);
              return `<div class="document-line"><div class="line-head"><div><h3>${esc(l.name || p.name)}</h3><small>${esc(l.barcode || p.barcode)} · ${l.quantity} шт.${d.type === "transfer" ? " · Принято: " + (l.accepted || 0) : ""}</small></div><div class="card-actions">${editable ? (d.type === "receipt" && p.kind === "phone" ? button("Сканировать серийники", `scanReceipt('${id}','${l.id}')`, "primary") : button(p.kind === "phone" ? "Выбрать / сканировать телефоны" : "Изменить количество", `editLine('${id}','${l.id}')`)) + button("Убрать строку", `removeLine('${id}','${l.id}')`) : ""}</div></div><p>${priv() ? "Закупка: " + money(l.buy) + " / шт. · " : ""}Продажа: ${money(l.sell)} / шт.</p>${p.kind === "phone" ? `<div class="tags">${(d.type === "receipt" ? l.serials : l.serial_ids.map((i) => unit(i)?.serial || i)).map((v) => `<span>${esc(v)}</span>`).join("") || "<small>Серийные номера ещё не выбраны</small>"}</div>` : ""}</div>`;
            })
            .join("")
        : '<div class="empty"><h2>Добавьте первую позицию</h2><p>Выберите товар из каталога.</p></div>'
    }</div>${d.type === "sale" ? `<div class="sale-total">Итого: ${money(d.lines.reduce((s, l) => s + l.quantity * l.sell, 0))}</div>` : ""}`;
  if(d.type==='receipt' && priv())$('content').insertAdjacentHTML('beforeend',`<section class="panel receipt-costs"><h2>Стоимость этой приёмки</h2><p>Проверьте фактическую цену каждой позиции. Цена из карточки не используется.</p>${d.lines.map(l=>`<div class="receipt-cost-row"><div><b>${esc(l.name)}</b><small>${l.quantity} шт. × ${money(l.buy)} = ${l.buy===null?'Неизвестно':money(l.quantity*l.buy)}</small></div>${editable?button('Указать цену',`receiptPriceDialog('${id}','${l.id}')`):''}</div>`).join('')}<div class="sale-total">Итого: ${d.lines.some(l=>l.buy===null)?'Есть неизвестная стоимость':money(d.lines.reduce((sum,l)=>sum+l.quantity*l.buy,0))}</div></section>`);
  const serialForm = $("outgoing-serial");
  if (serialForm)
    serialForm.onsubmit = (e) => {
      e.preventDefault();
      const serial = new FormData(serialForm).get("serial");
      act({ action: "serial_add", id, serial }, () => {
        toast("Телефон добавлен");
        $("outgoing-serial-input")?.focus();
      });
    };
}
function catalogMatches(products, query) {
  const q = String(query || "")
    .trim()
    .toLowerCase();
  if (!q) return products;
  return products
    .filter(
      (p) =>
        p.barcode.toLowerCase() === q ||
        (p.sku || "").toLowerCase().includes(q) ||
        positionLabel(p).toLowerCase().includes(q) ||
        p.barcode.toLowerCase().includes(q),
    )
    .sort(
      (a, b) =>
        Number(b.barcode.toLowerCase() === q) -
        Number(a.barcode.toLowerCase() === q),
    );
}
function addLine(id, presetProduct) {
  const d = doc(id);
  if (d.type !== "receipt") return addLineClassic(id, presetProduct);
  show(
    `<h2>Добавить товар в приёмку</h2><p>Отсканируйте штрих-код или найдите позицию по названию.</p><form autocomplete="off"><label>Поиск товара<input id="receipt-product-search" name="query" autocomplete="off" spellcheck="false" placeholder="Название или штрих-код + Enter"></label><p class="hint">Сканер должен отправлять Enter после кода. Для телефона сразу откроется ввод серийного номера.</p><button type="submit" class="primary full" data-submit>Найти по штрих-коду</button></form><p id="receipt-search-status" class="hint" role="status" aria-live="polite"></p><div id="receipt-product-results" class="product-search-results"></div><div class="picker-action">${priv() ? button("＋ Создать новую позицию", `editProduct(undefined,'${id}')`) : ""}</div>`,
    () => submitSearch(),
  );
  const input = $("receipt-product-search"),
    results = $("receipt-product-results"),
    status = $("receipt-search-status");
  function choose(productId) {
    if (busy) return;
    const current = doc(id);
    const unnumbered = data.balances[productId][current.shop];
    if (current.opening && prod(productId).kind === "phone" && unnumbered > 0) {
      show(`<h2>Уже учтено без номеров: ${unnumbered} шт.</h2><p>${esc(positionLabel(prod(productId)))} · ${esc(data.shops[current.shop])}</p>
        ${button("Указать номера прежнего остатка", `attachLegacy('${productId}',${current.shop})`, "primary")}
        <button class="secondary" id="additional-units">Добавить дополнительные экземпляры</button>`);
      $("additional-units").onclick = () => chooseLine(productId);
      return;
    }
    chooseLine(productId);
  }
  function chooseLine(productId) {
    const current = doc(id);
    if (current.status !== "draft") return toast("Приёмка уже проведена");
    const existing = current.lines.find((l) => l.product === productId);
    const open = () => {
      const line = doc(id).lines.find((l) => l.product === productId);
      if (prod(productId).kind === "phone") scanReceipt(id, line.id);
      else editLine(id, line.id);
    };
    if (existing) {
      open();
      return;
    }
    act({ action: "line", id, product: productId, quantity: 1 }, open);
  }
  function update() {
    const matches = catalogMatches(stockProducts(), input.value);
    status.textContent = matches.length
      ? "Найдено позиций: " + matches.length
      : "Товар не найден. Проверьте код или создайте новую позицию.";
    results.innerHTML = matches
      .map((p) => {
        const existing = doc(id).lines.some((l) => l.product === p.id);
        return `<button type="button" class="product-search-row" data-product="${p.id}" data-submit><span class="product-search-icon">${p.kind === "phone" ? "▯" : "▣"}</span><span><b>${esc(positionLabel(p))}</b><small>${esc(p.barcode)} · ${productType(p)}${existing ? " · Уже в приёмке" : ""}</small></span><span class="product-search-next">${p.kind === "phone" ? "К серийникам" : "Количество"} →</span></button>`;
      })
      .join("");
    results
      .querySelectorAll("[data-product]")
      .forEach(
        (button) => (button.onclick = () => choose(button.dataset.product)),
      );
  }
  function submitSearch() {
    const q = input.value.trim().toLowerCase();
    if (!q) {
      status.textContent = "Отсканируйте штрих-код или введите название.";
      input.focus();
      return;
    }
    const exact = data.products.filter((p) => p.kind!=="service" && p.barcode.toLowerCase() === q);
    const matches = exact.length ? exact : catalogMatches(stockProducts(), q);
    if (matches.length === 1) {
      choose(matches[0].id);
      return;
    }
    update();
    status.textContent = matches.length
      ? "По этому запросу несколько позиций. Выберите нужную ниже."
      : "Товар с таким кодом не найден. Проверьте код или создайте позицию.";
  }
  input.oninput = update;
  if (presetProduct) {
    const p = prod(presetProduct);
    if (p) input.value = p.barcode;
  }
  update();
}
function addLineClassic(id, presetProduct) {
  const d = doc(id),
    sale = d.type === "customer_return" ? doc(d.sale) : null,
    options = sale
      ? sale.lines.map((l) => ({ p: prod(l.product), saleLine: l.id }))
      : data.products.filter(p=>p.kind!=="service" || d.type==="sale").map((p) => ({ p }));
  show(
    `<h2>Добавить товар</h2><p>Выберите позицию из каталога. Для нового товара сначала создайте карточку.</p><div class="picker-action">${priv() ? button("＋ Создать новую позицию", `editProduct(undefined,'${id}')`) : ""}</div><form><label>Позиция<select name="product" required>${options
      .filter((x) => !d.lines.some((l) => l.product === x.p.id))
      .map(
        (x) =>
          `<option value="${x.p.id}" ${x.p.id === presetProduct ? "selected" : ""} data-sale-line="${x.saleLine || ""}">${esc(x.p.name)} · ${esc(x.p.barcode)}</option>`,
      )
      .join(
        "",
      )}</select></label><p>Телефоны добавляются сканированием или выбором экземпляров. Количество аксессуаров можно изменить в строке.</p><button class="primary full" data-submit type="submit">Добавить</button></form>`,
    (f, form) => {
      const option = form.querySelector("select").selectedOptions[0];
      if (!option) return toast("Все позиции уже добавлены или каталог пуст");
      act(
        {
          action: "line",
          id,
          product: f.get("product"),
          quantity: 1,
          sale_line: option.dataset.saleLine || null,
        },
        () => {
          $("dialog").close();
          const updated = doc(id),
            l = updated.lines.find((l) => l.product === f.get("product"));
          if (prod(l.product).kind === "phone" && updated.type === "receipt")
            scanReceipt(id, l.id);
          else editLine(id, l.id);
        },
      );
    },
  );
}
function lineUnits(d, l) {
  if (d.type === "customer_return") {
    const original = doc(d.sale).lines.find((x) => x.id === l.sale_line);
    return original.serial_ids
      .map(unit)
      .filter((u) => u.status === "sold" && u.sale === d.sale);
  }
  return data.units.filter(
    (u) =>
      u.product === l.product && u.shop === d.shop && u.status === "available",
  );
}
function editLine(id, lineId) {
  const receipt=doc(id),receiptLine=receipt.lines.find(l=>l.id===lineId);
  if(receipt.type==='receipt' && prod(receiptLine.product).kind==='phone')return receiptPriceDialog(id,lineId);
  const d = doc(id),
    l = d.lines.find((x) => x.id === lineId),
    p = prod(l.product),
    phone = p.kind === "phone",
    units = phone ? lineUnits(d, l) : [];
  show(
    `<h2>${esc(positionLabel(p))}</h2><form>${
      phone
        ? `<label>Сканировать для выбора<input id="select-scan" autocomplete="off" placeholder="Серийный номер + Enter"></label><p class="hint">Отметьте телефоны. Выбрано: <b id="selection-count">${l.serial_ids.length}</b></p><div class="serial-choices">${
            units
              .filter(
                (u) =>
                  !["sale", "writeoff", "supplier_return"].includes(d.type) ||
                  l.serial_ids.includes(u.id),
              )
              .map(
                (u) =>
                  `<label><input type="checkbox" name="ids" value="${u.id}" ${l.serial_ids.includes(u.id) ? "checked" : ""}>${esc(u.serial)}</label>`,
              )
              .join("") || "<p>Доступных экземпляров нет.</p>"
          }</div>`
        : `<label>Количество<input name="quantity" type="number" min="1" step="1" required value="${l.quantity}"></label>`
    }<div class="grid2">${priv() ? priceInput("buy", d.type === "receipt" ? "Фактическая закупка за штуку, ₽" : "Закупка за штуку, ₽", l.buy, d.type !== "receipt" || d.opening) : ""}${d.type === "sale" && !cashier() ? priceInput("sell", "Фактическая цена продажи, ₽", l.sell) : ""}</div><button class="primary full" data-submit type="submit">Сохранить строку</button></form>`,
    (f) => {
      try {
        const b = { action: "update_line", id, line: lineId };
        if (phone) b.serial_ids = f.getAll("ids");
        else b.quantity = Number(f.get("quantity"));
        if (priv() && d.type === "receipt") b.buy = price(f, "buy", Boolean(d.opening));
        if (d.type === "sale" && !cashier()) b.sell = price(f, "sell");
        act(b, () => {
          $("dialog").close();
        });
      } catch (e) {
        toast(e.message);
      }
    },
  );
  if (phone) {
    const f = $("form").querySelector("form");
    f.onchange = () =>
      ($("selection-count").textContent =
        f.querySelectorAll("[name=ids]:checked").length);
    $("select-scan").onkeydown = (e) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      const value = e.target.value.trim().toLowerCase(),
        u = units.find((u) => u.serial.toLowerCase() === value);
      if (!u)
        return toast(
          "Этот телефон недоступен в выбранном магазине или продаже",
        );
      let input = f.querySelector(`[value="${u.id}"]`);
      if (!input) {
        const label = document.createElement("label");
        input = document.createElement("input");
        input.type = "checkbox";
        input.name = "ids";
        input.value = u.id;
        label.append(input, document.createTextNode(u.serial));
        f.querySelector(".serial-choices").append(label);
      }
      if (input.checked) toast("Этот телефон уже выбран");
      else {
        input.checked = true;
        f.onchange();
        toast("Телефон выбран");
      }
      e.target.value = "";
    };
  }
}
function removeLine(id, line) {
  if (confirm("Убрать позицию из черновика?"))
    act({ action: "remove_line", id, line });
}
function cancelDoc(id) {
  if (confirm("Отменить этот черновик? Остатки не изменятся."))
    act({ action: "cancel", id });
}
function postDocument(id) {
  const d = doc(id);
  if (
    confirm(
      d.type === "transfer"
        ? "Отправить товар? Он перейдёт в статус «В пути»."
        : "Провести документ и изменить остатки?",
    )
  )
    act({ action: "post", id });
}
function scanReceipt(id, lineId) {
  const d = doc(id),
    l = d.lines.find((x) => x.id === lineId),
    p = prod(l.product);
  let queue = [],
    running = false;
  show(
    `<h2>${esc(positionLabel(p))}</h2><p>${d.opening ? "Начальные остатки" : "Приёмка"} №${d.number} · ${esc(data.shops[d.shop])}</p><form autocomplete="off"><label>Серийный номер<input name="serial" id="receipt-scan" required maxlength="100" autocomplete="off" spellcheck="false" placeholder="Сканируйте серийник + Enter"></label><button class="primary full" type="submit">Добавить в приёмку +1</button></form><p class="hint">Каждый новый номер увеличивает количество в этой строке приёмки. Складской остаток изменится после проведения всего документа.</p><p id="scan-count" aria-live="polite">В позиции: ${l.quantity} шт.</p><div id="scan-log" role="status" aria-live="polite"></div><div id="scan-existing" class="tags"></div><div class="card-actions" style="margin-top:20px"><button id="scan-next" class="primary">Следующая позиция →</button><button id="scan-price" class="secondary">Указать закупочную цену</button><button id="scan-done" class="secondary">К документу</button></div>`,
    (f) => {
      const value = String(f.get("serial")).trim();
      if (!value) return;
      queue.push(value);
      scanPending++;
      input.value = "";
      input.focus();
      pump();
    },
  );
  const input = $("receipt-scan"),
    count = $("scan-count"),
    log = $("scan-log"),
    next = $("scan-next"),
    done = $("scan-done"),
    existing = $("scan-existing");
  function existingTags() {
    const line = doc(id).lines.find((x) => x.id === lineId);
    existing.innerHTML = line.serials
      .map(
        (v) =>
          `<span>${esc(v)} <button class="tag-remove" data-serial="${esc(v)}" title="Убрать ошибочно введённый номер">×</button></span>`,
      )
      .join("");
    existing.querySelectorAll("button").forEach(
      (b) =>
        (b.onclick = () => {
          if (scanPending) return toast("Дождитесь сохранения");
          act(
            {
              action: "remove_scan",
              id,
              line: lineId,
              serial: b.dataset.serial,
            },
            () => {
              existingTags();
              count.textContent =
                "В позиции: " +
                doc(id).lines.find((x) => x.id === lineId).quantity +
                " шт.";
            },
          );
        }),
    );
  }
  existingTags();
  $("scan-price").onclick=()=>{if(scanPending)return toast("Дождитесь сохранения");receiptPriceDialog(id,lineId,true);};
  next.onclick = () => {
    if (scanPending) return toast("Дождитесь сохранения");
    addLine(id);
  };
  done.onclick = () => {
    if (scanPending) return toast("Дождитесь сохранения");
    $("dialog").close();
  };
  async function pump() {
    if (running) return;
    running = true;
    next.disabled = done.disabled = true;
    while (queue.length) {
      const value = queue.shift();
      count.textContent =
        "Сохраняем " + value + " · В очереди: " + queue.length;
      const line = document.createElement("p");
      try {
        const r = await api("/api/action", {
          action: "scan",
          id,
          line: lineId,
          serial: value,
        });
        data = r.state;
        render();
        line.textContent = "✓ " + value + " — добавлен в приёмку";
        line.style.color = "#187d65";
        existingTags();
      } catch (e) {
        line.textContent =
          "✕ " +
          value +
          " — " +
          e.message +
          " При сбое связи повторите сканирование: дубль не добавится.";
        line.style.color = "#b14d3d";
      } finally {
        scanPending--;
      }
      log.prepend(line);
      if (log.children.length > 20) log.lastElementChild.remove();
    }
    count.textContent =
      "В позиции: " +
      doc(id).lines.find((x) => x.id === lineId).quantity +
      " шт.";
    next.disabled = done.disabled = false;
    running = false;
  }
}
function receive(id) {
  const d = doc(id);
  show(
    `<h2>Принять перемещение №${d.number}</h2><p>${esc(data.shops[d.shop])} → ${esc(data.shops[d.to])}</p><form><label>Серийный номер полученного телефона<input id="receive-scan" autocomplete="off" placeholder="Сканируйте номер + Enter"></label>${d.lines
      .map((l) => {
        const p = prod(l.product);
        return `<section class="stock-section" data-line="${l.id}"><h3>${esc(positionLabel(p))}</h3><p>Отправлено ${l.quantity} шт. · Ранее принято ${l.accepted || 0}</p>${p.kind === "phone" ? `<div class="serial-choices">${l.serial_ids.map((i) => `<label><input type="checkbox" name="units" value="${i}" ${(l.accepted_ids || []).includes(i) ? "checked disabled" : ""}>${esc(unit(i).serial)}</label>`).join("")}</div>` : `<label>Всего принято с учётом предыдущих приёмок<input name="accepted" type="number" min="${l.accepted || 0}" max="${l.quantity}" step="1" required value="${l.accepted || 0}"></label>`}</section>`;
      })
      .join(
        "",
      )}<p>Подтвердите только фактически полученное. Остаток отправления останется в пути.</p><button data-submit type="submit" class="primary full">Подтвердить приёмку</button></form>`,
    (_, form) => {
      const lines = d.lines.map((l) => {
        const section = form.querySelector(`[data-line="${l.id}"]`);
        if (prod(l.product).kind === "phone") {
          const ids = [...section.querySelectorAll("[name=units]:checked")].map(
            (x) => x.value,
          );
          return { line: l.id, accepted: ids.length, serial_ids: ids };
        }
        return {
          line: l.id,
          accepted: Number(section.querySelector("[name=accepted]").value),
        };
      });
      act({ action: "accept", id, lines }, () => {
        $("dialog").close();
        toast("Фактическое получение подтверждено");
      });
    },
  );
  const input = $("receive-scan");
  input.onkeydown = (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    const value = input.value.trim().toLowerCase(),
      u = data.units.find((u) => u.serial.toLowerCase() === value);
    const checkbox = u && $("form").querySelector(`[value="${u.id}"]`);
    if (!checkbox) return toast("Телефон отсутствует в этом перемещении");
    if (checkbox.checked) toast("Этот телефон уже отмечен");
    else {
      checkbox.checked = true;
      toast("Получение телефона отмечено");
    }
    input.value = "";
  };
}
async function userList() {
  try {
    users = await api("/api/users");
    if (tab !== "users") return;
    $("content").innerHTML =
      `<div class="heading"><div><div class="eyebrow">ЛИЧНЫЕ ДОСТУПЫ</div><h1>Сотрудники</h1><p>Каждая операция связана с личной учётной записью сотрудника.</p></div>${button("＋ Добавить сотрудника", "editUser()", "primary")}</div><div class="panel" style="margin-top:25px">${users.map((u) => `<button class="doc-link" onclick="editUser('${u.id}')"><div><b>${esc(u.name)}</b><span>${esc(u.login)} · ${roles[u.role]}${u.shop !== null ? " · " + esc(data.shops[u.shop]) : ""}</span></div><span class="status">${u.active ? "Активен" : "Отключён"}</span></button>`).join("")}</div>`;
  } catch (e) {
    toast(e.message);
  }
}
function editUser(id) {
  const u = users.find((x) => x.id === id) || {
    login: "",
    name: "",
    role: "manager",
    shop: 0,
    active: 1,
  };
  show(
    `<h2>${id ? "Доступ сотрудника" : "Новый сотрудник"}</h2><form><label>Имя<input name="name" required maxlength="100" value="${esc(u.name)}"></label><label>Логин<input placeholder="Например, продавец1" name="login" type="text" required maxlength="200" value="${esc(u.login)}" autocomplete="off"></label><label>Пароль${id ? " (оставьте пустым, чтобы сохранить)" : ""}<input name="password" type="password" autocomplete="new-password" minlength="6" maxlength="200" ${id ? "" : "required"}></label><label>Роль<select name="role" onchange="if(this.value==='technician')this.form.elements.shop.value='1'">${Object.entries(
      roles,
    )
      .map(
        ([k, v]) =>
          `<option value="${k}" ${u.role === k ? "selected" : ""}>${v}</option>`,
      )
      .join(
        "",
      )}</select></label><label>Магазин сотрудника<select name="shop" onchange="if(this.form.elements.role.value==='technician')this.value='1'">${storeOptions(u.shop ?? 0, false)}</select></label><label class="check"><input name="active" type="checkbox" ${u.active ? "checked" : ""}>Доступ активен</label><p>Придумайте логин для входа. Пароль — от 6 символов. Менеджер работает со складом и кассой своей точки. Кассир видит простую кассу, продажи и остатки; закупка и прибыль скрыты. Возвраты и изъятия выполняет руководитель. Мастер ремонта работает только в Центральном: готовит смету и выполняет заказы; цены утверждает администратор.</p><button class="primary full" data-submit type="submit">Сохранить доступ</button></form>`,
    async (f) => {
      if (busy) return;
      busy = true;
      try {
        await api("/api/users", {
          id,
          login: f.get("login"),
          name: f.get("name"),
          role: f.get("role"),
          shop: f.get("role")==="technician"?1:Number(f.get("shop")),
          active: f.has("active"),
          password: f.get("password") || undefined,
        });
        busy=false;
        $("dialog").close();
        await refresh();
        toast("Доступ сохранён");
      } catch (e) {
        toast(e.message);
      } finally {
        busy = false;
      }
    },
  );
}
function auditScreen() {
  $("content").innerHTML =
    `<div class="heading"><div><div class="eyebrow">КОНТРОЛЬ ОПЕРАЦИЙ</div><h1>История действий</h1><p>Кто, когда и какой документ оформил.</p></div></div><div class="panel" style="margin-top:25px">${
      data.audit
        .slice()
        .reverse()
        .map(
          (a) =>
            `<div class="event"><div><b>${esc(a.action)}</b><p>${esc(a.actor)}${a.document ? " · " + types[doc(a.document)?.type] + " №" + doc(a.document)?.number : ""}</p></div><time>${fmt(a.at)}</time>${a.document ? button("Открыть", `openDoc('${a.document}')`) : ""}</div>`,
        )
        .join("") || '<div class="empty">История пока пуста</div>'
    }</div>`;
}
function exportCSV() {
  const rows = [
    [
      "Позиция",
      "Штрих-код",
      "Бренд", "Артикул", "Тип", "Цвет", "Память ГБ", "ОЗУ ГБ", "Магазин",
      "Количество",
      ...(priv() ? ["Ориентировочная закупка"] : []),
      "Продажа за штуку",
    ],
    ...stockProducts().flatMap((p) =>
      data.shops.map((n, i) => [
        p.name,
        p.barcode, p.brand || "", p.sku || "", productType(p), p.color || "", p.storageGb || "", p.ramGb || "",
        n,
        p.quantities[i],
        ...(priv() ? [p.buy === null ? "?" : p.buy / 100] : []),
        p.sell / 100,
      ]),
    ),
  ];
  const csv =
      "\uFEFF" +
      rows
        .map((r) =>
          r
            .map((v) => {
              let str = String(v);
              if (/^[=+@\-]/.test(str)) str = "'" + str;
              return '"' + str.replace(/"/g, '""') + '"';
            })
            .join(";"),
        )
        .join("\r\n"),
    url = URL.createObjectURL(
      new Blob([csv], { type: "text/csv;charset=utf-8" }),
    ),
    a = document.createElement("a");
  a.href = url;
  a.download = "АлиДжон-остатки.csv";
  a.click();
  URL.revokeObjectURL(url);
}
(async () => {
  try {
    session = await api("/api/session");
    if (session.user) {
      data = await api("/api/state");
      render();
    } else loginScreen(session.needs_setup);
  } catch (e) {
    $("app").innerHTML =
      '<div class="empty"><h2>Не удалось подключиться к базе</h2><p>' +
      esc(e.message) +
      '</p><button class="primary" onclick="location.reload()">Повторить</button></div>';
  }
})();

function attachLegacy(id, store) {
  const p = prod(id);
  show(
    `<h2>Уточнить прежний остаток</h2><p>${esc(positionLabel(p))} · ${esc(data.shops[store])}</p><form><label>Серийные номера, по одному на строку<textarea name="serials" rows="6" required></textarea></label><p>Не больше ${data.balances[id][store]} номеров. Общее количество не увеличится: номера относятся к уже учтённым телефонам.</p><button class="primary full" data-submit type="submit">Сохранить номера</button></form>`,
    (f) =>
      act(
        {
          action: "attach_legacy",
          product: id,
          shop: store,
          serials: f
            .get("serials")
            .split(/\r?\n/)
            .map((x) => x.trim())
            .filter(Boolean),
        },
        () => productDetails(id),
      ),
  );
}
function incoming() {
  return data.documents.filter(
    (d) =>
      d.type === "transfer" &&
      ["in_transit", "partial"].includes(d.status) &&
      canStore(d.to) &&
      (scopeShop() < 0 || d.to === scopeShop()),
  );
}
function transferDirection(d,compact=false) {
 const remaining=d.lines.reduce((n,l)=>n+l.quantity-(l.accepted||0),0);
 return `<div class="transfer-direction ${compact?'is-compact':''}"><span class="transfer-endpoint transfer-source"><small>Откуда</small><b>${esc(data.shops[d.shop])}</b></span><span class="transfer-route-arrow" aria-hidden="true">→</span><span class="transfer-endpoint transfer-destination"><small>Куда</small><b>${esc(data.shops[d.to])}</b></span><span class="transfer-remaining">${['in_transit','partial'].includes(d.status)?'Ожидает приёмки: '+remaining+' шт.':d.status==='received'?'Получено на точке':'Черновик перемещения'}</span></div>`;
}
function docRow(d) {
  return `<button class="doc-link" onclick="openDoc('${d.id}')"><div class="doc-main"><span class="doc-kind-icon">${{ receipt: "↓", transfer: "⇄", sale: "↗", customer_return: "↩", supplier_return: "↩", writeoff: "−", inventory: "✓" }[d.type]}</span><div><b>${d.opening ? "Начальные остатки" : types[d.type]} №${d.number}</b><span>${esc(data.shops[d.shop])}${d.to !== null ? " → " + esc(data.shops[d.to]) : ""} · ${d.lines.reduce((s, l) => s + l.quantity, 0)} шт.</span>${d.type==='transfer'?transferDirection(d,true):''}</div></div><div class="doc-right"><span class="status ${d.status}">${statuses[d.status]}</span><small>${fmt(d.created)}</small></div></button>`;
}
let screenRequest = 0;
function dashboardRange(shop=scopeShop()) {
 const events=data.documents.filter(d=>d.status==='posted'&&['sale','customer_return'].includes(d.type)&&(shop<0||d.shop===shop)).map(d=>{try{return new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Moscow'}).format(new Date(d.posted||d.created));}catch{return '';}}).filter(Boolean).sort();
 const today=analyticsToday(),from=selectedFrom||selectedDate||events[0]||today,to=selectedTo||selectedDate||[today,events.at(-1)||today].sort().at(-1);
 return {from,to};
}
function dashboardOpen(metric,shop=scopeShop()) {
 if(scanPending||busy)return toast('Дождитесь сохранения');
 if(!Number.isInteger(shop)||shop< -1||shop>2||(!priv()&&shop!==session.user.shop))return;
 selectedShop=shop;filter=shop;
 if(metric==='stock')return go('products');
 if(metric==='cash'||metric==='profit')return go('finance');
 if(metric==='transfers'){tab='transfer';currentDoc=null;docFilter='pending';return render();}
 if(metric==='home')return go('home');
 const range=dashboardRange(shop),days=(Date.parse(range.to)-Date.parse(range.from))/86400000+1;
 if(days>366){go('finance');return toast('Полный период открыт в финансах. Подробная аналитика доступна за период до 366 дней.');}
 analyticsRequest++;analyticsOwner=[session.user.id,session.user.role,session.user.shop].join(':');analyticsReport=null;analyticsPreset='custom';
 analyticsFilters={...range,brand:'',kind:metric==='services'?'service':'',product:'',employee:'',payment:'',eventMode:'',q:''};
 go('analytics');
}
function dashboardMetric(id,label,value,hint,theme='',shop=scopeShop(),compact=false) {
 const action=`dashboardOpen('${id}',${shop})`;
 return compact?`<button type="button" class="shop-stat" data-shop-metric="${id}" onclick="${action}"><span>${label}</span><strong data-shop-value>${value}</strong><small>${hint}</small></button>`:`<button type="button" class="dashboard-metric ${theme}" data-dashboard-metric="${id}" onclick="${action}"><span class="metric-label">${label}</span><strong data-dashboard-value>${value}</strong><small>${hint}</small><span class="metric-link" aria-hidden="true">Открыть →</span></button>`;
}
const dashboardMoney=value=>value===null||value===undefined?'Не определено':money(value);
const dashboardPercent=value=>value===null||value===undefined?'—':Number(value).toLocaleString('ru-RU',{maximumFractionDigits:1})+'%';
function dashboardShop(item) {
 const id=item.shop;
 return `<article class="shop-card panel" data-dashboard-shop="${id}"><header class="shop-card-heading"><span class="store-number">0${id+1}</span><button type="button" class="shop-open" aria-label="Открыть магазин ${id+1}" onclick="dashboardOpen('home',${id})">${esc(item.name)} <span aria-hidden="true">↗</span></button></header><div class="dashboard-shop-metrics">${dashboardMetric('stock','Товаров на складе',item.inventoryUnits+' шт.','Остатки сейчас','',id,true)}${dashboardMetric('cash','Наличные в кассе',money(item.cash),'Доступно сейчас','',id,true)}${dashboardMetric('sales','Чеков продажи',item.salesCount,'Сумма продаж: '+money(item.revenue),'',id,true)}${dashboardMetric('revenue','Выручка',money(item.netRevenue),'После возвратов','',id,true)}${dashboardMetric('services','Оказано услуг',item.serviceSoldUnits??'—','Возвращено: '+(item.serviceReturnedUnits??'—'),' ',id,true)}${priv()?dashboardMetric('gross-profit','Валовая прибыль',dashboardMoney(item.grossProfit),'До расходов магазина','',id,true)+dashboardMetric('margin','Валовая маржа',dashboardPercent(item.grossMarginPercent),'Прибыль / выручка','',id,true)+dashboardMetric('profit','После расходов',dashboardMoney(item.profit),'Учтены расходы и списания','',id,true):''}</div><div class="dashboard-shop-footer"><button type="button" data-shop-metric="transfers" onclick="dashboardOpen('transfers',${id})">Входящие перемещения: <strong data-shop-value>${data.documents.filter(d=>d.type==='transfer'&&d.to===id&&['in_transit','partial'].includes(d.status)).length}</strong> →</button><button type="button" onclick="dashboardOpen('home',${id})">Рабочий стол магазина <span aria-hidden="true">→</span></button></div></article>`;
}
async function home() {
 const root=$('content'),request=++screenRequest;
 root.innerHTML='<div class="small-empty">Собираем рабочий стол…</div>';
 try {
  const report=await api(reportURL());
  if(tab!=='home'||root!==$('content')||request!==screenRequest)return;
  const shop=scopeShop(),pending=incoming(),scopedDocs=data.documents.filter(inShop);
  const title=shop<0?'Рабочий стол':`Магазин ${shop+1} · ${data.shops[shop]}`;
  const totals=report.shops.reduce((a,item)=>({revenue:a.revenue+item.netRevenue,grossSales:a.grossSales+item.revenue,cash:a.cash+item.cash,stock:a.stock+item.inventoryUnits,sales:a.sales+item.salesCount,services:a.services+(item.serviceSoldUnits||0),serviceReturns:a.serviceReturns+(item.serviceReturnedUnits||0),serviceNet:a.serviceNet+(item.netServiceUnits||0)}),{revenue:0,grossSales:0,cash:0,stock:0,sales:0,services:0,serviceReturns:0,serviceNet:0});
  const sumKnown=key=>report.shops.some(item=>item[key]===null||item[key]===undefined)?null:report.shops.reduce((n,item)=>n+item[key],0);
  const gross=sumKnown('grossProfit'),profit=sumKnown('profit'),margin=gross===null||totals.revenue<=0?null:gross/totals.revenue*100;
  const allDrafts=scopedDocs.filter(d=>d.status==='draft'&&canStore(d.shop)),drafts=allDrafts.slice(-4).reverse(),recent=scopedDocs.filter(d=>!['draft','cancelled'].includes(d.status)).slice(-6).reverse();
  const metrics=dashboardMetric('cash',shop<0?'Наличные в кассах':'Наличные в кассе',money(totals.cash),'Доступно сейчас','is-cash')+dashboardMetric('revenue','Выручка после возвратов',money(totals.revenue),'За выбранный период','is-revenue')+dashboardMetric('sales','Чеков продажи',totals.sales,'Сумма продаж: '+money(totals.grossSales))+dashboardMetric('services','Оказано услуг',totals.services,'Возвращено: '+totals.serviceReturns+' · после возвратов: '+totals.serviceNet)+dashboardMetric('stock','На складе сейчас',totals.stock+'<em>шт.</em>','Только товары · текущие остатки','is-stock')+(priv()?dashboardMetric('gross-profit','Валовая прибыль',dashboardMoney(gross),'После себестоимости · до расходов','is-profit')+dashboardMetric('margin','Валовая маржа',dashboardPercent(margin),'Доля валовой прибыли в выручке')+dashboardMetric('profit','Прибыль после расходов',dashboardMoney(profit),'Учтены расходы и списания','is-profit'):'');
  root.innerHTML=`<div class="dashboard-home"><section class="work-hero"><div class="work-hero-main"><div class="eyebrow">ТОВАРЫ · ПРОДАЖИ · РЕЗУЛЬТАТ</div><h1>${esc(title)}</h1><p>Касса и остатки — на сейчас.<br>Продажи, услуги и заработок — за выбранный период.</p><div class="hero-actions"><button class="primary hero-primary" onclick="go('pos')">Открыть кассу <span>↗</span></button><button class="hero-secondary" onclick="repairsStartIntake()">Принять в ремонт <span>⌁</span></button></div></div><div class="hero-status-card"><span class="hero-status-label">СЕЙЧАС В РАБОТЕ</span><div class="hero-work-count"><strong>${allDrafts.length}</strong><span>черновиков<br>можно продолжить</span></div><div class="hero-status-divider"></div><button data-dashboard-metric="transfers" onclick="dashboardOpen('transfers')"><span><i class="status-pulse"></i> Ожидают приёмки</span><b>${pending.length} →</b></button><button onclick="go('repairs')"><span>Ремонты на точках</span><b id="overview-repairs-count">Открыть →</b></button></div></section><div class="workspace-section-label"><span>КАССА И РЕЗУЛЬТАТ</span><button class="export" onclick="dashboardOpen('revenue')">Открыть аналитику ↗</button></div><details class="overview-period"><summary>Период показателей: ${esc(reportPeriodLabel())}</summary>${periodPicker()}</details><div class="dashboard-metrics">${metrics}</div><section class="workflow-actions dashboard-actions"><button type="button" data-action="receipt" data-dashboard-action="receipt" onclick="newDocument('receipt')"><span class="workflow-icon">↓</span><div><b>Принять товар</b><small>Поступление и фактическая закупка</small></div><span class="workflow-arrow">↗</span></button><button type="button" data-action="transfer" data-dashboard-action="transfer" onclick="newDocument('transfer')"><span class="workflow-icon">⇄</span><div><b>Переместить товар</b><small>Отправка и приёмка на точке</small></div><span class="workflow-arrow">↗</span></button><button type="button" data-action="repairs" data-dashboard-action="repair" onclick="go('repairs')"><span class="workflow-icon">⌁</span><div><b>Открыть сервис</b><small>Заявки и работа мастерской</small></div><span class="workflow-arrow">↗</span></button></section>${shop<0?`<div class="workspace-section-label"><span>МАГАЗИНЫ</span><small>Каждый показатель открывает свой раздел</small></div><div class="dashboard-shop-grid">${report.shops.map(dashboardShop).join('')}</div>`:`<div class="quick-actions scope-quick-actions"><button onclick="dashboardOpen('stock')"><span class="quick-icon">▣</span><b>Склад магазина</b><small>Товары и конкретные экземпляры</small></button><button onclick="dashboardOpen('cash')"><span class="quick-icon">₽</span><b>Касса магазина</b><small>Деньги и кассовые операции</small></button><button onclick="newDocument('transfer')"><span class="quick-icon">⇄</span><b>Переместить товар</b><small>Отправить на другую точку</small></button></div>`}<div class="work-queue-grid"><section class="panel work-queue"><div class="section-head"><div><span class="eyebrow">СЛЕДУЮЩИЙ ШАГ</span><h2>Продолжить работу</h2></div><span class="section-number">${allDrafts.length}</span></div>${drafts.map(docRow).join('')||'<div class="quiet-empty"><span class="empty-check">✓</span><b>Всё завершено</b><p>Новых незавершённых документов нет.</p></div>'}</section><section class="panel work-queue"><div class="section-head"><div><span class="eyebrow">ВХОДЯЩИЕ</span><h2>Нужно принять</h2></div><span class="section-number">${pending.length}</span></div>${pending.map(docRow).join('')||'<div class="quiet-empty"><span class="empty-check">✓</span><b>Все отправления приняты</b><p>Товар уже доступен на точках.</p></div>'}</section></div><div class="workspace-section-label"><span>ЛЕНТА ДВИЖЕНИЙ</span><button class="export" onclick="go('operations')">Другие операции ↗</button></div><section class="panel recent-movements">${recent.map(docRow).join('')||'<div class="quiet-empty"><b>Здесь появится движение</b><p>Создайте позицию и оформите первую приёмку.</p></div>'}</section></div>`;
  api('/api/repairs'+(shop>=0?'?shop='+shop:'')).then(result=>{if(root!==$('content')||tab!=='home'||request!==screenRequest)return;const summary=result.summary;if(summary&&Number.isInteger(summary.active))$('overview-repairs-count').textContent=summary.active+' в работе →';}).catch(()=>{});
 }catch(error){if(root===$('content'))root.innerHTML='<div class="error">'+esc(error.message)+'</div>';}
}

function operationsHome() {
  $("content").innerHTML =
    `<div class="heading"><div><div class="eyebrow">ДОПОЛНИТЕЛЬНЫЕ ДЕЙСТВИЯ</div><h1>Другие операции</h1><p>Возвраты, списания и контроль истории.</p></div></div><div class="operation-grid">${[
      [
        "↩",
        "Возврат покупателя",
        "Найти исходную продажу и вернуть товар в магазин",
        "newDocument('customer_return')",
      ],
      [
        "↥",
        "Возврат поставщику",
        "Вернуть товар поставщику с указанием причины",
        "newDocument('supplier_return')",
      ],
      [
        "−",
        "Списание",
        "Списать повреждённый или утраченный товар",
        "newDocument('writeoff')",
      ],
      [
        "◷",
        "История действий",
        "Посмотреть, кто и когда оформил операцию",
        "go('audit')",
      ],
    ]
      .map(
        ([icon, title, text, action]) =>
          `<button class="operation-card" onclick="${action}"><span class="quick-icon">${icon}</span><h2>${title}</h2><p>${text}</p><span class="operation-arrow">→</span></button>`,
      )
      .join(
        "",
      )}</div><div class="card-actions">${button("Все возвраты", "go('returns')")}${button("Все списания", "go('writeoff')")}</div>`;
}
async function adminHome() {
  if (session.user.role !== "admin") {
    go("home");
    return;
  }
  const root = $("content");
  root.innerHTML =
    '<div class="small-empty">Загружаем администрирование…</div>';
  try {
    users = await api("/api/users");
    if (tab !== "admin" || root !== $("content")) return;
    const unknown = stockProducts().filter((p) => p.buy === null),
      missingManagers = data.shops
        .map((name, i) => ({ name, i }))
        .filter(
          ({ i }) =>
            !users.some(
              (u) => u.active && u.role === "manager" && u.shop === i,
            ),
        );
    root.innerHTML = `<div class="heading"><div><div class="eyebrow">ГЛАВНЫЙ АДМИНИСТРАТОР</div><h1>Администрирование</h1><p>Сотрудники, доступы и готовность магазинов к работе.</p></div>${button("＋ Добавить сотрудника", "editUser()", "primary")}</div><div class="admin-grid"><section class="panel"><div class="section-head"><h2>Магазины</h2><span class="section-number">3</span></div>${data.shops
      .map((n, i) => {
        const managers = users.filter(
          (u) => u.active && u.role === "manager" && u.shop === i,
        );
        return `<div class="store-admin"><span class="store-symbol">▣</span><div><h3>${esc(n)}</h3><p>${managers.length ? managers.map((u) => esc(u.name)).join(", ") : "Менеджер ещё не назначен"}</p></div><b>${stockProducts().reduce((n, p) => n + p.quantities[i], 0)} <small>шт.</small></b></div>`;
      })
      .join(
        "",
      )}</section><section class="panel"><div class="section-head"><h2>Что проверить</h2></div><button class="attention-row" onclick="showUnknownPurchases()"><span class="attention-icon">?</span><div><b>Закупочные цены</b><p>${unknown.length ? "Не заполнены у " + unknown.length + " позиций" : "Все закупочные цены заполнены"}</p></div><span>→</span></button><button class="attention-row" onclick="go('users')"><span class="attention-icon">♙</span><div><b>Доступы магазинов</b><p>${missingManagers.length ? "Нет менеджера: " + missingManagers.map((x) => esc(x.name)).join(", ") : "Во всех магазинах назначены менеджеры"}</p></div><span>→</span></button><div class="admin-help"><b>Закупка скрыта от менеджеров</b><p>Менеджер работает с документами своего магазина и видит продажные цены.</p></div></section></div><div class="section-head recent-head"><div><h2>Сотрудники <span class="muted">${users.length}</span></h2><p>Личные аккаунты и назначенные роли.</p></div>${button("Все сотрудники", "go('users')", "export")}</div><div class="panel">${users
      .slice(0, 8)
      .map(
        (u) =>
          `<button class="doc-link" onclick="editUser('${u.id}')"><div class="doc-main"><span class="person-icon">${esc(u.name[0])}</span><div><b>${esc(u.name)}</b><span>${roles[u.role]}${u.shop !== null ? " · " + esc(data.shops[u.shop]) : ""}</span></div></div><span class="status ${u.active ? "received" : "cancelled"}">${u.active ? "Активен" : "Отключён"}</span></button>`,
      )
      .join("")}</div>`;
    root.insertAdjacentHTML('beforeend', `<section class="panel data-safety-panel"><h2>Сохранность данных</h2><div id="data-safety-status"><p>Проверяем резервные копии…</p></div></section>`);
    if(typeof dataSafetyMount==='function')dataSafetyMount();
  } catch (e) {
    root.innerHTML = '<div class="error">' + esc(e.message) + "</div>";
  }
}
function showUnknownPurchases() {
  const rows = stockProducts().filter((p) => p.buy === null);
  show(
    `<h2>Неизвестные закупочные цены</h2><p>Заполните цены, когда появятся данные о закупке.</p>${rows.map((p) => `<button class="doc-link" onclick="editProduct('${p.id}')"><div><b>${esc(positionLabel(p))}</b><span>${esc(p.barcode)}</span></div><span class="status partial">Указать цену →</span></button>`).join("") || '<div class="quiet-empty"><b>Все цены заполнены</b></div>'}`,
  );
}

let financeRequest = 0;
async function financeScreen() {
  const root = $("content"),
    request = ++financeRequest;
  root.innerHTML = '<div class="small-empty">Загружаем кассу…</div>';
  try {
    const report = await api(reportURL());
    if (
      tab !== "finance" ||
      root !== $("content") ||
      request !== financeRequest
    )
      return;
    const shop = scopeShop();
    root.innerHTML = `<div class="heading"><div><div class="eyebrow">ФИНАНСЫ И КАССА</div><h1>${shop < 0 ? "Деньги по точкам" : `Касса · Магазин ${shop + 1}`}</h1><p>Продажи и операции за период: ${esc(reportPeriodLabel())}. Текущая касса учитывает всю историю.</p></div><div class="card-actions">${button(cashier()?"＋ Внести наличные":"＋ Кассовая операция", "cashDialog()", "primary")}${!cashier()?button("⇄ Перевести деньги", "cashTransferDialog()", "primary"):""}</div></div>${periodPicker()}${report.shops.map((s) => `<section class="panel finance-shop"><h2>${esc(s.name)}</h2><div class="summary-strip"><div><span>Выручка после возвратов</span><b>${money(s.netRevenue)}</b></div><div><span>Наличные сейчас</span><b>${money(s.cash)}</b></div><div><span>Наличные на начало периода</span><b>${money(s.cashOpening)}</b></div><div><span>Наличные на конец периода</span><b>${money(s.cashClosing)}</b></div></div><div class="cash-details"><span>Наличные продажи: <b>${money(s.cashSales)}</b></span><span>Карта: <b>${money(s.cardSales)}</b></span><span>Возвраты: <b>${money(s.refunds)}</b></span><span>Расходы: <b>${money(s.expenses)}</b></span>${priv() ? `<span>Себестоимость: <b>${money(s.knownCost)}</b></span><span>Прибыль: <b>${s.profit === null ? "Не определена" : money(s.profit)}</b></span>` : ""}</div></section>`).join("")}<div class="section-head recent-head"><h2>Кассовые операции</h2></div><div class="panel">${report.entries.map((e) => `<div class="event"><div><b>${cashTypes[e.type]} · ${esc(data.shops[e.shop])}${e.type === "transfer" ? " → " + esc(data.shops[e.to]) : ""} · ${money(e.amount)}</b><p>${esc(e.reason)} · ${esc(e.actor)}</p></div><time>${fmt(e.at)}</time></div>`).join("") || '<div class="small-empty">Ручных операций за период нет. Продажи и возвраты учтены автоматически.</div>'}</div>`;
    if(report.topProducts?.length)root.insertAdjacentHTML('beforeend',`<section class="panel report-products"><h2>Товары и услуги за период</h2><div class="table-wrap"><table><thead><tr><th>Позиция</th><th>Продано, шт.</th><th>Выручка после возвратов</th></tr></thead><tbody>${report.topProducts.map(p=>`<tr><td>${esc(p.name)}<small>${p.kind==='service'?'Услуга':'Товар'}</small></td><td>${p.quantity}</td><td>${money(p.netRevenue)}</td></tr>`).join('')}</tbody></table></div></section>`);
  } catch (error) {
    if (root === $("content"))
      root.innerHTML = '<div class="error">' + esc(error.message) + "</div>";
  }
}
const cashTypes = {
  opening: "Начальный остаток",
  deposit: "Внесение",
  withdrawal: "Изъятие",
  expense: "Расход",
  transfer: "Перевод между кассами",
  repair_payment: "Выплата затрат ремонта",
};
function cashDialog() {
  show(
    `<h2>Кассовая операция</h2><form><label>Магазин<select name="shop">${storeOptions(scopeShop() >= 0 ? scopeShop() : 0)}</select></label><label>Тип<select name="type">${Object.entries(
      cashTypes,
    )
      .filter(([k]) => cashier() ? k === "deposit" : k !== "transfer" && k !== "repair_payment" && (priv() || k !== "opening"))
      .map(([k, v]) => `<option value="${k}">${v}</option>`)
      .join(
        "",
      )}</select></label>${priceInput("amount", "Сумма, ₽", 0)}<label>Назначение<textarea name="reason" maxlength="500" required></textarea></label><p>Изъятие и расход не могут превышать наличные в кассе.</p><button type="submit" data-submit class="primary full">Сохранить</button></form>`,
    (f) =>
      saveCash({
        shop: Number(f.get("shop")),
        type: f.get("type"),
        amount: price(f, "amount"),
        reason: f.get("reason"),
      }),
  );
}
function cashTransferDialog() {
  const source = scopeShop() >= 0 ? scopeShop() : 0;
  show(
    `<h2>Перевод между кассами</h2><form><label>Откуда<select name="shop">${storeOptions(source)}</select></label><label>Куда<select name="to">${storeOptions((source + 1) % 3, false)}</select></label>${priceInput("amount", "Сумма, ₽", 0)}<label>Назначение<textarea name="reason" maxlength="500" required></textarea></label><p>Одна операция уменьшит кассу отправителя и увеличит кассу получателя. Общая сумма денег и прибыль не изменятся.</p><button type="submit" data-submit class="primary full">Перевести деньги</button></form>`,
    (f) =>
      saveCash({
        type: "transfer",
        shop: Number(f.get("shop")),
        to: Number(f.get("to")),
        amount: price(f, "amount"),
        reason: f.get("reason"),
      }),
  );
}
async function saveCash(body) {
  if (busy) return;
  busy = true;
  $("form")
    .querySelectorAll("button[type=submit]")
    .forEach((b) => (b.disabled = true));
  try {
    await api("/api/cash", body);
    $("dialog").close();
    await financeScreen();
    toast("Операция сохранена");
  } catch (error) {
    toast(error.message);
  } finally {
    busy = false;
    $("form")
      .querySelectorAll("button[type=submit]")
      .forEach((b) => (b.disabled = false));
  }
}

function restoreBackupDialog() {
 show(`<h2>Восстановление базы</h2><p>Все текущие данные будут заменены данными копии. Перед заменой сервер сохранит текущую базу. Все сотрудники выйдут из аккаунтов.</p><form><label>Полная копия SQLite (до 128 МБ)<input type="file" name="backup" accept=".sqlite,.sqlite3,.db" required></label><button type="submit" class="primary" data-submit>Проверить копию</button></form>`,async(values,form)=>{
  const file=form.elements.backup.files[0];
  if(!file || file.size>128*1024*1024)return toast('Выберите копию до 128 МБ');
  const button=form.querySelector('button');button.disabled=true;
  try {
   const owner=session,response=await fetch('/api/backup/upload',{method:'POST',headers:{'Content-Type':'application/vnd.sqlite3','X-CSRF-Token':session.csrf},body:file});
   const result=await response.json();if(owner!==session)return;if(!response.ok)throw Error(result.error||'Не удалось проверить копию');
   show(`<h2>Копия проверена</h2><p>Товаров: ${result.counts.products}. Экземпляров: ${result.counts.units}. Документов: ${result.counts.documents}. Сотрудников: ${result.counts.staff}. Ремонтов: ${result.counts.repairs||0}.</p>${result.version===1?'<p class="notice">Копия прежней версии: заказов ремонта в ней нет.</p>':''}<p>После восстановления используйте логин и пароль, сохранённые в этой копии.</p><form><label>Ваш текущий пароль администратора<input type="password" name="password" autocomplete="current-password" required></label><label>Введите ВОССТАНОВИТЬ<input name="confirmation" required></label><button type="submit" class="primary" data-submit>Заменить базу данными копии</button></form>`,async(values,form)=>{
    const button=form.querySelector('button');button.disabled=true;
    try {await api('/api/backup/restore',{id:result.id,password:values.get('password'),confirm:values.get('confirmation')});location.reload();}
    catch(error){toast(error.message);button.disabled=false;}
   });
  }catch(error){toast(error.message);button.disabled=false;}
 });
}

function receiptPriceDialog(id,lineId,resumeScan=false) {
 const d=doc(id),line=d.lines.find(l=>l.id===lineId);
 show(`<h2>Фактическая закупочная цена</h2><p>${esc(line.name)} · ${line.quantity} шт.</p><form>${priceInput('buy','Цена за единицу в этой приёмке, ₽',line.buy,Boolean(d.opening))}<p class="hint">${d.opening?'Для прежних остатков можно оставить «?» — прибыль будет неопределённой.':'Введите фактическую цену. Нулевая стоимость допустима, неизвестная — только в начальных остатках.'}</p><button type="submit" class="primary full" data-submit>Сохранить цену</button></form>`,f=>{
  try {act({action:'update_line',id,line:lineId,buy:price(f,'buy',Boolean(d.opening))},()=>{if(resumeScan)scanReceipt(id,lineId);else $('dialog').close();});}catch(error){toast(error.message);}
 });
}
async function serialHistory(id) {
 const item=unit(id);if(!item)return toast('Экземпляр недоступен');
 show('<h2>История экземпляра</h2><p id="serial-history-loading">Загружаем движения…</p>');
 const loading=$('serial-history-loading');
 try {
  const history=await api('/api/history?serial='+encodeURIComponent(item.serial));
  if(!document.contains(loading)||!$('dialog').open)return;
  const current=history.unit;
  show(`<h2>История экземпляра</h2><p class="codes">${esc(current.serial)}</p><p>${esc(positionLabel(prod(current.product)))} · ${unitStatuses[current.status]}</p>${history.events.map(d=>`<div class="event"><div><b>${types[d.type]} №${d.number}</b><p>${esc(data.shops[d.shop])}${d.to!==null?' → '+esc(data.shops[d.to]):''} · ${statuses[d.status]} · ${esc(d.actor)}</p></div><time>${fmt(d.created)}</time></div>`).join('')||'<p>Документов по этому экземпляру нет.</p>'}<p class="hint">Отображаются документы, доступные вашей роли.</p>`);
 }catch(error){if(document.contains(loading))loading.textContent=error.message;}
}
let posDraftId=null,posQuery='',posPayment='cash';
const posViews=new Map();let posLayoutObserver=null;
const posViewKey=()=>session?.user?[session.user.id,session.user.role,scopeShop()].join(':'):'';
function posRememberView(){
 const cart=document.querySelector('.pos-cart[data-pos-owner]');if(!cart)return;
 posViews.set(cart.dataset.posOwner,{draftId:cart.dataset.posDraft,payment:$('pos-payment')?.value||'cash',tender:$('pos-tender')?.value||'',scrollTop:cart.querySelector('.pos-cart-lines')?.scrollTop||0,draftActions:cart.querySelector('.pos-draft-actions')?.open||false});
}
function clearPosWorkspace(){posViews.clear();posDraftId=null;posQuery='';posPayment='cash';posLayoutObserver?.disconnect();posLayoutObserver=null;}
function posMeasureCart(){
 const cart=document.querySelector('.pos-shell .pos-cart');if(!cart)return;
 const headerHeight=Math.ceil(document.querySelector('.pos-shell .workspace-header')?.getBoundingClientRect().height||0);
 cart.style.setProperty('--pos-header-height',headerHeight+'px');
 const available=Math.max(0,Math.floor(window.innerHeight-Math.max(headerHeight+12,cart.getBoundingClientRect().top)-16))+'px';
 if(cart.style.getPropertyValue('--pos-available-height')!==available)cart.style.setProperty('--pos-available-height',available);
}
function posObserveLayout(){
 posLayoutObserver?.disconnect();posLayoutObserver=new ResizeObserver(()=>posMeasureCart());
 for(const element of document.querySelectorAll('.pos-shell .workspace-header,.pos-shell .lab-notice,.pos-shell #transfer-notification-banner'))posLayoutObserver.observe(element);
 posMeasureCart();
}
window.addEventListener('resize',()=>posMeasureCart());
function posDraft() {
 let draft=doc(posDraftId);
 if(!draft || draft.status!=='draft' || draft.type!=='sale' || draft.shop!==scopeShop() || draft.actor_id!==session.user.id)draft=data.documents.filter(d=>d.type==='sale'&&d.status==='draft'&&d.shop===scopeShop()&&d.actor_id===session.user.id).at(-1);
 posDraftId=draft?.id||null;return draft;
}
function posScreen({reset=false}={}) {
 if(!reset)posRememberView();
 const draft=posDraft(),lines=draft?.lines||[],sum=lines.reduce((n,l)=>n+l.quantity*l.sell,0);
 const viewKey=posViewKey();if(reset)posViews.delete(viewKey);
 const previous=posViews.get(viewKey),saved=previous&&(previous.draftId===(draft?.id||'')||(!previous.draftId&&draft))?previous:null;
 posPayment=saved?.payment||(draft?.payment||'cash');
 const services=data.products.filter(p=>p.kind==='service'&&p.posFavorite===true);
 $('content').innerHTML=`<div class="pos-grid"><section class="panel pos-pick"><form id="pos-search-form"><div class="pos-search-anchor"><label for="pos-search">Серийный номер, штрихкод или название</label><input id="pos-search" type="search" value="${esc(posQuery)}" autocomplete="off" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="pos-suggestions" placeholder="Сканируйте код или начните вводить название"><div id="pos-suggestions" class="pos-suggestions" role="listbox" aria-label="Результаты поиска" hidden></div></div><button type="submit" class="primary" data-submit>Добавить / найти</button></form><section class="pos-quick-services"><div class="pos-services-heading"><h3>Быстрые услуги</h3><button type="button" class="export" onclick="go('services')">Все услуги${priv()?' и настройка':' '} →</button></div>${services.length?`<div class="service-shortcuts">${services.map(p=>`<button type="button" class="secondary" onclick="posAddProduct('${p.id}')">${esc(positionLabel(p))}<b>${money(p.sell)}</b></button>`).join('')}</div>`:'<p class="hint">Частые услуги пока не выбраны. Все услуги доступны через поиск и отдельный раздел.</p>'}</section><div id="pos-results"></div></section><section class="panel pos-cart" data-pos-owner="${esc(viewKey)}" data-pos-draft="${esc(draft?.id||'')}"><div class="section-head pos-cart-head"><h2>Продажа ${draft?'№'+draft.number:''}</h2><span class="section-number">${lines.reduce((n,l)=>n+l.quantity,0)} поз.</span></div><div class="pos-cart-lines" role="region" tabindex="0" aria-label="Товары в продаже">${lines.map(l=>`<div class="pos-line"><div><b>${esc(l.name)}</b><small>${l.quantity} × ${money(l.sell)}${l.serial_ids.length?' · '+l.serial_ids.map(id=>esc(unit(id)?.serial||'')).join(', '):''}</small></div><strong>${money(l.quantity*l.sell)}</strong><button class="export" aria-label="Убрать ${esc(l.name)}" onclick="posRemove('${l.id}')">×</button></div>`).join('')||'<div class="quiet-empty"><b>Корзина пуста</b><p>Добавьте товар или услугу слева.</p></div>'}</div><div class="pos-checkout-panel"><div class="sale-total">К оплате <b>${money(sum)}</b></div><label>Способ оплаты<select id="pos-payment" onchange="posPayment=this.value;posChange()"><option value="cash" ${posPayment==='cash'?'selected':''}>Наличные</option><option value="card" ${posPayment==='card'?'selected':''}>Карта / безналичные</option></select></label><div id="pos-tender-wrap"><label>Получено, ₽<input id="pos-tender" value="${esc(saved?.tender||'')}" inputmode="decimal" placeholder="Сумма от покупателя" oninput="posChange()"></label><p id="pos-change" aria-live="polite"></p></div><button id="pos-checkout" class="primary full" data-submit ${!lines.length?'disabled':''} onclick="posCheckout()">Завершить продажу</button>${draft?`<details class="pos-draft-actions" ${saved?.draftActions?'open':''}><summary>Черновик сохранён</summary><p class="hint">Остатки изменятся после завершения продажи.</p><button class="export full" onclick="posCancel()">Отменить эту продажу</button></details>`:''}</div></section></div>`;
 const input=$('pos-search');posActiveSuggestion=-1;posSuggestionsOpen=Boolean(posQuery.trim());
 input.oninput=()=>{posQuery=input.value;posActiveSuggestion=-1;posSuggestionsOpen=Boolean(posQuery.trim());posResults();};
 input.onfocus=()=>{if(posQuery.trim()){posSuggestionsOpen=true;posResults();}};
 input.onkeydown=event=>{
  if(event.key==='Escape'){event.preventDefault();posCloseSuggestions();return;}
  if(['ArrowDown','ArrowUp'].includes(event.key)){
   event.preventDefault();posSuggestionsOpen=true;const rows=posSearchRows();if(!rows.length)return;
   posActiveSuggestion=posActiveSuggestion<0?(event.key==='ArrowDown'?0:rows.length-1):(posActiveSuggestion+(event.key==='ArrowDown'?1:-1)+rows.length)%rows.length;posResults();$('pos-suggestion-'+posActiveSuggestion)?.scrollIntoView({block:'nearest'});
  } else if(event.key==='Enter'&&posSuggestionsOpen&&posActiveSuggestion>=0){event.preventDefault();posChooseSuggestion(posActiveSuggestion);}
 };
 $('pos-search-form').onsubmit=e=>{e.preventDefault();posScan(input.value);};
 posResults();posChange();
 posObserveLayout();
 const cartLines=document.querySelector('.pos-cart-lines');if(saved&&cartLines)cartLines.scrollTop=saved.scrollTop;
}
let posActiveSuggestion=-1,posSuggestionsOpen=false;
function posSearchRows() {
 const q=posQuery.trim().toLowerCase(),selected=new Set((posDraft()?.lines||[]).flatMap(l=>l.serial_ids));
 const serialProducts=new Set(q?data.units.filter(u=>u.shop===scopeShop()&&u.status==='available'&&!selected.has(u.id)&&u.serial.toLowerCase().includes(q)).map(u=>u.product):[]);
 const matches=new Map(catalogMatches(data.products,posQuery).map(p=>[p.id,p]));
 for(const p of data.products)if(serialProducts.has(p.id))matches.set(p.id,p);
 return [...matches.values()].filter(p=>p.kind==='service'||p.quantities[scopeShop()]>0).slice(0,20).map(p=>({type:'product',id:p.id,product:p}));
}
function posCloseSuggestions(){posSuggestionsOpen=false;posActiveSuggestion=-1;const list=$('pos-suggestions');if(list)list.hidden=true;$('pos-search')?.setAttribute('aria-expanded','false');$('pos-search')?.removeAttribute('aria-activedescendant');}
function posChooseSuggestion(index){const row=posSearchRows()[index];if(!row)return;posCloseSuggestions();posAddProduct(row.id);}
function posResults() {
 const list=$('pos-suggestions'),input=$('pos-search');if(!list||!input)return;
 const rows=posSearchRows(),open=posSuggestionsOpen;
 list.hidden=!open;input.setAttribute('aria-expanded',String(open));
 if(posActiveSuggestion>=rows.length)posActiveSuggestion=-1;
 if(posActiveSuggestion>=0)input.setAttribute('aria-activedescendant','pos-suggestion-'+posActiveSuggestion);else input.removeAttribute('aria-activedescendant');
 list.innerHTML=rows.length?rows.map((row,index)=>`<button type="button" role="option" id="pos-suggestion-${index}" data-pos-product="${esc(row.id)}" aria-selected="${index===posActiveSuggestion}" class="pos-suggestion ${index===posActiveSuggestion?'is-active':''}" onpointerdown="event.preventDefault()" onclick="posChooseSuggestion(${index})"><span><b>${esc(positionLabel(row.product))}</b><small>${row.product.kind==='service'?'Услуга · '+esc(row.product.barcode):esc(row.product.barcode)+' · '+row.product.quantities[scopeShop()]+' шт. на точке'+(row.product.kind==='phone'?' · Выбрать экземпляр':'')}</small></span><strong>${money(row.product.sell)}</strong></button>`).join(''):'<div class="pos-search-empty">Ничего не найдено. Проверьте код или откройте наличие других точек.</div>';
 const goods=stockProducts().filter(p=>p.quantities[scopeShop()]>0);
 $('pos-results').innerHTML=`<details class="pos-catalog" ${posQuery?'':'open'}><summary>Товары на точке <span>${goods.length}</span></summary><div class="pos-product-list">${goods.slice(0,40).map(p=>`<button type="button" class="product-search-row" onclick="posAddProduct('${p.id}')"><span><b>${esc(positionLabel(p))}</b><small>${esc(p.barcode)} · ${p.quantities[scopeShop()]} шт.</small></span><strong>${money(p.sell)}</strong></button>`).join('')||'<p class="hint">Доступных товаров пока нет. Примите входящее перемещение или поступление.</p>'}</div></details>`;
}
document.addEventListener('pointerdown',event=>{if($('pos-suggestions')&&!event.target.closest('.pos-search-anchor'))posCloseSuggestions();});
async function posMutate(body) {const r=await api('/api/action',body);data=r.state;return r.result;}
async function ensurePosDraft() {
 let d=posDraft();if(!d){posDraftId=await posMutate({action:'create',type:'sale',shop:scopeShop(),payment:posPayment});d=doc(posDraftId);}return d;
}
async function posScan(value) {
 if(busy)return;const q=String(value).trim();if(!q)return;
 const serial=data.units.find(u=>u.serial.toLowerCase()===q.toLowerCase()&&u.shop===scopeShop()&&u.status==='available');
 if(serial)return posAddSerial(serial.id);
 const exact=data.products.find(p=>p.barcode.toLowerCase()===q.toLowerCase());
 if(exact)return posAddProduct(exact.id);
 posQuery=q;posSuggestionsOpen=true;posActiveSuggestion=-1;posResults();toast('Выберите позицию в строке поиска');
}
async function posAddSerial(unitId) {
 if(busy)return;busy=true;
 try {const d=await ensurePosDraft();await posMutate({action:'serial_add',id:d.id,serial:unit(unitId).serial});posQuery='';posScreen();$('pos-search').focus({preventScroll:true});}
 catch(error){toast(error.message);}finally{busy=false;}
}
function posSelectableUnits(productId) {
 const selected=new Set((posDraft()?.lines||[]).flatMap(l=>l.serial_ids));
 return data.units.filter(u=>u.product===productId&&u.shop===scopeShop()&&u.status==='available'&&!selected.has(u.id));
}
function posPickUnit(productId) {
 const p=prod(productId);if(!p||p.kind!=='phone')return;
 if(!posSelectableUnits(productId).length)return toast('Нет свободных экземпляров с серийным номером');
 show(`<div class="pos-unit-picker"><h2>Выберите экземпляр</h2><p class="pos-unit-product">${esc(positionLabel(p))}</p><label class="pos-unit-search">IMEI или серийный номер<input type="search" id="pos-unit-search" autocomplete="off" placeholder="Отсканируйте или введите номер"></label><p class="pos-unit-hint">Выберите телефон, который передаёте покупателю. Полный номер можно отсканировать и нажать Enter.</p><div class="pos-unit-count" id="pos-unit-count"></div><p class="pos-unit-status" id="pos-unit-status" role="status" hidden></p><div class="pos-unit-results" id="pos-unit-results"></div></div>`);
 const input=$('pos-unit-search'),results=$('pos-unit-results'),status=$('pos-unit-status');
 const choose=id=>{if(busy)return;$('dialog').close();posAddSerial(id);};
 const update=()=>{
  const q=input.value.trim().toLowerCase(),available=posSelectableUnits(productId),matches=available.filter(u=>u.serial.toLowerCase().includes(q));
  $('pos-unit-count').textContent=q?'Найдено: '+matches.length+' · доступно к выбору: '+available.length:'Доступно к выбору: '+available.length;
  status.hidden=true;
  results.innerHTML=matches.slice(0,100).map(u=>`<button type="button" class="product-search-row pos-unit-option" data-pos-unit="${esc(u.id)}"><span><code>${esc(u.serial)}</code><small>На этой точке</small></span><b>Выбрать →</b></button>`).join('')||'<p class="pos-unit-hint">Номер не найден среди доступных экземпляров этой позиции.</p>';
  if(matches.length>100)results.insertAdjacentHTML('beforeend','<p class="pos-unit-hint">Показаны первые 100 экземпляров. Уточните номер в поиске.</p>');
  results.querySelectorAll('[data-pos-unit]').forEach(button=>button.onclick=()=>choose(button.dataset.posUnit));
 };
 input.oninput=update;input.onkeydown=event=>{
  if(event.key!=='Enter')return;event.preventDefault();
  const q=input.value.trim().toLowerCase(),exact=posSelectableUnits(productId).find(u=>u.serial.toLowerCase()===q);
  if(exact)choose(exact.id);else{status.textContent='Выберите экземпляр из списка или отсканируйте полный номер.';status.hidden=false;}
 };update();
}
async function posAddProduct(productId) {
 if(busy)return;const p=prod(productId);if(!p)return;
 if(p.kind!=='service'&&p.quantities[scopeShop()]<=0)return toast('Товар недоступен на этой точке. Сначала подтвердите получение или приёмку.');
 if(p.kind==='phone') {
  posPickUnit(productId);return;
 }
 busy=true;
 try {
  const d=await ensurePosDraft(),line=d.lines.find(l=>l.product===productId);
  if(line&&p.kind!=='service'&&line.quantity>=p.quantities[scopeShop()])throw Error('В корзине уже всё доступное количество этой позиции');
  if(line)await posMutate({action:'update_line',id:d.id,line:line.id,quantity:line.quantity+1});
  else await posMutate({action:'line',id:d.id,product:productId,quantity:1});
  posQuery='';posScreen();$('pos-search').focus({preventScroll:true});
 }catch(error){toast(error.message);}finally{busy=false;}
}
async function posRemove(lineId) {
 if(busy)return;busy=true;try{await posMutate({action:'remove_line',id:posDraftId,line:lineId});posScreen();}catch(error){toast(error.message);}finally{busy=false;}
}
function posChange() {
 if(!$('pos-tender-wrap'))return;
 $('pos-tender-wrap').hidden=posPayment!=='cash';
 const sum=(posDraft()?.lines||[]).reduce((n,l)=>n+l.quantity*l.sell,0),raw=$('pos-tender').value.trim().replace(',','.');
 const tender=/^\d+(?:\.\d{1,2})?$/.test(raw)?Math.round(Number(raw)*100):null;
 $('pos-change').textContent=tender===null?'Введите сумму, чтобы рассчитать сдачу':tender<sum?'Не хватает '+money(sum-tender):'Сдача: '+money(tender-sum);
}
async function posCheckout() {
 if(busy)return;const d=posDraft();if(!d?.lines.length)return;
 const sum=d.lines.reduce((n,l)=>n+l.quantity*l.sell,0);
 if(posPayment==='cash') {
  const raw=$('pos-tender').value.trim().replace(',','.');
  if(!/^\d+(?:\.\d{1,2})?$/.test(raw)||Math.round(Number(raw)*100)<sum)return toast('Укажите полученную сумму не меньше суммы продажи');
 }
 busy=true;$('pos-checkout').disabled=true;
 try {if(d.payment!==posPayment)await posMutate({action:'payment',id:d.id,payment:posPayment});await posMutate({action:'post',id:d.id});posDraftId=null;posQuery='';posScreen({reset:true});toast('Продажа завершена · '+money(sum));}
 catch(error){toast(error.message);if($('pos-checkout'))$('pos-checkout').disabled=false;}finally{busy=false;}
}
async function posCancel() {
 if(busy||!confirm('Отменить эту продажу?'))return;busy=true;
 try{await posMutate({action:'cancel',id:posDraftId});posDraftId=null;posScreen({reset:true});}catch(error){toast(error.message);}finally{busy=false;}
}

function inventoryScreen() {
 if(!priv())return go('home');
 const d=currentDoc&&doc(currentDoc);
 if(d?.type==='inventory') {
  const editable=d.status==='draft';
  $('content').innerHTML=`<div class="heading"><div><button class="export" onclick="currentDoc=null;inventoryScreen()">← Инвентаризации</button><h1>Инвентаризация №${d.number}</h1><p>${esc(data.shops[d.shop])} · ${esc(d.reason)} · ${statuses[d.status]}</p></div>${editable?button('Завершить инвентаризацию',`postInventory('${d.id}')`,'primary')+button('Отменить пересчёт',`cancelDoc('${d.id}')`):''}</div><div class="notice">Сначала пересчитайте позиции. У телефонов отмечайте реально найденные серийники. Если склад изменился после начала пересчёта, отмените черновик и начните новую инвентаризацию. Неизвестный серийник оформляется обычной приёмкой.</div><section class="panel"><div class="table-wrap"><table><thead><tr><th>Позиция</th><th>По учёту</th><th>Факт</th><th>Расхождение</th><th></th></tr></thead><tbody>${stockProducts().map(p=>{const line=d.lines.find(l=>l.product===p.id);return `<tr><td><b>${esc(positionLabel(p))}</b><small>${esc(p.barcode)}</small></td><td>${line?.expected??p.quantities[d.shop]}</td><td>${line?line.quantity:'Не считали'}</td><td>${line?((line.variance>0?'+':'')+line.variance):'—'}</td><td>${editable?button(line?'Пересчитать':'Указать факт',`inventoryCountDialog('${d.id}','${p.id}')`):''}</td></tr>`;}).join('')}</tbody></table></div></section>${d.correctedDocuments?.length?`<section class="panel"><h2>Документы корректировки</h2>${d.correctedDocuments.map(id=>{const linked=doc(id);return linked?docRow(linked):'';}).join('')}</section>`:''}`;
  return;
 }
 const inventories=data.documents.filter(d=>d.type==='inventory'&&inShop(d)).slice().reverse();
 $('content').innerHTML=`<div class="heading"><div><div class="eyebrow">ПРОВЕРКА ОСТАТКОВ</div><h1>Инвентаризация</h1><p>Сравните фактическое наличие с учётом. Расхождения оформляются связанными документами.</p></div>${button('＋ Начать пересчёт','newInventory()','primary')}</div><section class="panel">${inventories.map(docRow).join('')||'<div class="quiet-empty"><b>Инвентаризаций пока нет</b><p>Начните пересчёт одной точки.</p></div>'}</section>`;
}
function newInventory() {
 show(`<h2>Новая инвентаризация</h2><form><label>Магазин<select name="shop">${storeOptions(scopeShop()>=0?scopeShop():0)}</select></label><label>Причина / комментарий<textarea name="reason" required maxlength="1000" placeholder="Плановая сверка остатков"></textarea></label><button type="submit" class="primary full" data-submit>Начать пересчёт</button></form>`,f=>act({action:'create',type:'inventory',shop:Number(f.get('shop')),reason:f.get('reason')},id=>{$('dialog').close();currentDoc=id;tab='inventory';render();}));
}
function inventoryCountDialog(id,productId) {
 const d=doc(id),p=prod(productId),line=d.lines.find(l=>l.product===productId),units=data.units.filter(u=>u.product===productId&&u.shop===d.shop&&u.status==='available');
 show(`<h2>Фактическое наличие</h2><p>${esc(positionLabel(p))} · ${esc(data.shops[d.shop])}</p><form>${p.kind==='phone'?`<p>Отметьте найденные экземпляры. В учёте сейчас: ${units.length} с номерами.</p><div class="serial-choices">${units.map(u=>`<label><input type="checkbox" name="serial_ids" value="${u.id}" ${(line?.serial_ids||[]).includes(u.id)?'checked':''}>${esc(u.serial)}</label>`).join('')||'<p>Доступных серийников нет. Новые экземпляры добавляйте через приёмку.</p>'}</div>`:`<label>Насчитали, шт.<input name="counted" type="number" min="0" step="1" required value="${line?.quantity??''}"></label><p class="hint">Излишек будет отражён с неизвестной себестоимостью. Не подставляйте справочную цену вместо фактической закупки.</p>`}<button type="submit" class="primary full" data-submit>Сохранить пересчёт</button></form>`,f=>act({action:'inventory_count',id,product:productId,...(p.kind==='phone'?{serial_ids:f.getAll('serial_ids')}:{counted:Number(f.get('counted'))})},()=>{$('dialog').close();inventoryScreen();}));
}
function postInventory(id) {
 const d=doc(id);
 if(!d.lines.length)return toast('Сначала пересчитайте хотя бы одну позицию');
 if(confirm('Завершить пересчёт? Расхождения будут оформлены отдельными документами, проведённая инвентаризация не редактируется.'))act({action:'post',id},()=>inventoryScreen());
}
function catalogImportDialog() {
 show(`<h2>Импорт каталога CSV</h2><p>Добавляются новые карточки товаров и услуг. Остатки, документы и касса не заменяются. Совпадающие штрихкоды или артикулы блокируют импорт.</p><button class="export" type="button" onclick="downloadCatalogTemplate()">↓ Скачать шаблон</button><form><label>Файл CSV<input type="file" name="file" accept=".csv,text/csv" required></label><button type="submit" class="primary full" data-submit>Проверить и показать</button></form>`,async(f,form)=>{
  const file=form.elements.file.files[0];if(!file||file.size>2*1024*1024)return toast('Выберите CSV до 2 МБ');
  const button=form.querySelector('button');button.disabled=true;
  try {const csv=await file.text(),preview=await api('/api/catalog/import',{csv,apply:false});
   show(`<h2>Проверка каталога</h2><p>Новых позиций: ${preview.rows.length}. Ошибок: ${preview.errors.length}. Совпадений: ${preview.duplicates.length}.</p>${[...preview.errors,...preview.duplicates].map(e=>`<p class="error">Строка ${e.row}: ${esc(e.message)}</p>`).join('')}<div class="table-wrap"><table><thead><tr><th>Наименование</th><th>Штрихкод</th><th>Тип</th><th>Продажа</th></tr></thead><tbody>${preview.rows.slice(0,100).map(row=>`<tr><td>${esc([row.product.brand,row.product.name].filter(Boolean).join(' '))}</td><td>${esc(row.product.barcode)}</td><td>${productType(row.product)}</td><td>${money(row.product.sell)}</td></tr>`).join('')}</tbody></table></div>${preview.rows.length>100?'<p>Показаны первые 100 строк.</p>':''}${preview.valid?'<form><p>Импорт создаст карточки. Товар появится на складе только после приёмки.</p><button type="submit" class="primary full" data-submit>Добавить проверенные позиции</button></form>':'<p>Исправьте ошибки в файле и загрузите его снова.</p>'}`,preview.valid?async(f,form)=>{const b=form.querySelector('button');b.disabled=true;try{const result=await api('/api/catalog/import',{csv,apply:true});$('dialog').close();await refresh();toast('Добавлено позиций: '+(result.result?.created??preview.rows.length));}catch(error){toast(error.message);b.disabled=false;}}:undefined);
  }catch(error){toast(error.message);button.disabled=false;}
 });
}
function downloadCSVFile(name,rows) {
 const csv='\uFEFF'+rows.map(row=>row.map(value=>{let text=String(value??'');if(typeof value==='string' && /^\s*[=+@\-]/.test(text))text="'"+text;return '"'+text.replace(/"/g,'""')+'"';}).join(';')).join('\r\n');
 const a=document.createElement('a'),url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
const catalogHeaders=['brand','name','sku','barcode','kind','color','storageGb','ramGb','sell','buy','posFavorite'];
function downloadCatalogTemplate(){downloadCSVFile('АлиДжон-шаблон-каталога.csv',[catalogHeaders,['Samsung','Galaxy A55','A55-256-BLACK','880000000001','phone','Чёрный',256,16,39990,'',false]]);}
function exportCatalogCSV(){downloadCSVFile('АлиДжон-каталог.csv',[catalogHeaders,...data.products.map(p=>[p.brand,p.name,p.sku,p.barcode,p.kind,p.color,p.storageGb,p.ramGb,p.sell/100,p.buy===null?'':p.buy/100,p.kind==='service'&&p.posFavorite===true])]);}
