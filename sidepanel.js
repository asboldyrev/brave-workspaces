const $ = id => document.getElementById(id);
const ROOT_KEY = "bw.rootFolderId";
const SELECTED_KEY = "bw.selectedGroup";
const pinKey = () => `bw.pins.${rootId}`;
let pinnedIds = [];
let allGroupsExpanded = false;
let lastGroupData = [];
let windowId = null;
let liveMode = false;
let liveWorkspace = "home";
let syncEnabled = false;

let rootId = null;
let selectedGroupId = null;
let folders = [];
let importedPreview = null;
let renderVersion = 0;
let groupMutationInProgress = false;

function status(message, error = false) {
  $("status").textContent = message;
  $("status").classList.toggle("error", error);
}
function validUrl(value) {
  try { const url = new URL(value.trim()); return ["http:","https:"].includes(url.protocol) ? url.href : null; }
  catch { return null; }
}
async function bookmarkFolders() {
  const tree = await chrome.bookmarks.getTree();
  const result = [];
  function scan(nodes, depth) {
    for (const n of nodes) {
      if (!n.url && n.parentId) result.push({ id:n.id, title:n.title, depth });
      if (n.children) scan(n.children, depth + 1);
    }
  }
  scan(tree, 0);
  return result;
}
async function showSetup() {
  ++renderVersion;
  $("setup").hidden = false; $("workspace").hidden = true; $("create").hidden = true;
  folders = await bookmarkFolders();
  const select = $("root"); select.replaceChildren();
  for (const folder of folders) {
    const option = document.createElement("option");
    option.value = folder.id;
    option.textContent = "  ".repeat(Math.min(folder.depth,8)) + (folder.title || "Без названия");
    select.append(option);
  }
  if (rootId) select.value = rootId;
}
async function loadPins(groups) {
  const stored = await chrome.storage.local.get(pinKey());
  if (Object.prototype.hasOwnProperty.call(stored, pinKey())) {
    pinnedIds = stored[pinKey()].filter(id => groups.some(group => group.id === id));
  } else {
    pinnedIds = groups.slice(0, 8).map(group => group.id);
    await chrome.storage.local.set({[pinKey()]: pinnedIds});
  }
}
async function getGroups() {
  if (!rootId) return [];
  const children = await chrome.bookmarks.getChildren(rootId);
  return children.filter(n => !n.url);
}
function groupRow(group, count, activeId, usePinButton=true) {
  const row = document.createElement("div");
  row.className = "group-row";
  const open = document.createElement("button");
  open.className = "entry" + (activeId === group.id ? " active" : "");
  open.append(icon(activeId === group.id ? "folder-open" : "folder"));
  const label = document.createElement("span");
  label.className = "label";
  label.textContent = group.title || "Без названия";
  const number = document.createElement("span");
  number.className = "count";
  number.textContent = String(count);
  open.append(label, number);
  open.addEventListener("click", async () => {
    selectedGroupId = group.id;
    await chrome.storage.local.set({[SELECTED_KEY]: group.id});
    await render();
  });
  row.append(open);
  if (usePinButton) {
    const pinned = pinnedIds.includes(group.id);
    const pin = document.createElement("button");
    pin.className = "pin-button" + (pinned ? " pinned" : "");
    pin.title = pinned ? "Открепить группу" : "Закрепить группу";
    pin.setAttribute("aria-label", pin.title + ": " + group.title);
    pin.append(icon(pinned ? "pin-off" : "pin"));
    pin.addEventListener("click", async () => {
      pinnedIds = pinned
        ? pinnedIds.filter(id => id !== group.id)
        : [...pinnedIds, group.id];
      await chrome.storage.local.set({[pinKey()]: pinnedIds});
      await render();
    });
    row.append(pin);
  }
  return row;
}
function renderAllGroups() {
  const list = $("all-groups");
  const needle = $("group-search").value.trim().toLocaleLowerCase();
  const frag = document.createDocumentFragment();
  for (const {group, count} of lastGroupData) {
    if (needle && !(group.title || "").toLocaleLowerCase().includes(needle)) continue;
    frag.append(groupRow(group, count, selectedGroupId));
  }
  if (!frag.childNodes.length) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = "Группы не найдены";
    frag.append(empty);
  }
  list.replaceChildren(frag);
}
async function render() {
  const version = ++renderVersion;
  if (!rootId) return showSetup();
  const currentRoot = rootId;
  let root, groups;
  try {
    [root] = await chrome.bookmarks.get(currentRoot);
    groups = (await chrome.bookmarks.getChildren(currentRoot)).filter(n => !n.url);
  } catch {
    if (version !== renderVersion) return;
    rootId = null;
    return showSetup();
  }
  const groupData = await Promise.all(groups.map(async group => {
    const children = await chrome.bookmarks.getChildren(group.id);
    return {group, count: children.filter(n => !!n.url).length};
  }));
  if (version !== renderVersion) return;
  await loadPins(groups);
  if (version !== renderVersion) return;
  const activeId = groups.some(g => g.id === selectedGroupId) ? selectedGroupId : null;
  let activeNodes = [];
  if (activeId) activeNodes = (await chrome.bookmarks.getChildren(activeId)).filter(n => !!n.url);
  if (version !== renderVersion) return;
  selectedGroupId = activeId;
  lastGroupData = groupData;

  const pinnedFragment = document.createDocumentFragment();
  for (const {group, count} of groupData) {
    if (pinnedIds.includes(group.id)) pinnedFragment.append(groupRow(group, count, activeId));
  }
  if (!pinnedFragment.childNodes.length) {
    const info = document.createElement("div");
    info.className = "empty";
    info.textContent = "Закрепи нужные группы через «Все группы»";
    pinnedFragment.append(info);
  }
  $("groups").replaceChildren(pinnedFragment);

  const unpinned = $("active-unpinned");
  const current = groupData.find(item => item.group.id === activeId);
  unpinned.hidden = !current || pinnedIds.includes(activeId);
  unpinned.replaceChildren();
  if (!unpinned.hidden) unpinned.append(groupRow(current.group, current.count, activeId));

  $("all-group-count").textContent = String(groups.length);
  $("all-groups-panel").hidden = !allGroupsExpanded;
  $("all-groups-toggle").setAttribute("aria-expanded", String(allGroupsExpanded));
  $("all-chevron").replaceChildren(icon(allGroupsExpanded ? "chevron-up" : "chevron-down"));
  if (allGroupsExpanded) renderAllGroups();

  const itemFragment = document.createDocumentFragment();
  if (activeId) {
    for (const node of activeNodes) {
      const button = document.createElement("button");
      button.className = "entry";
      button.title = node.url;
      button.append(icon("external-link"));
      const label = document.createElement("span");
      label.className = "label";
      label.textContent = node.title || node.url;
      button.append(label);
      button.addEventListener("click", async () => {
        try {
          const response = await chrome.runtime.sendMessage({type:"OPEN_BOOKMARK",bookmarkId:node.id});
          if (response?.error) throw Error(response.error);
          status("Вкладка открыта");
        } catch(e) { status(e.message,true); }
      });
      itemFragment.append(button);
    }
    if (!activeNodes.length) {
      const empty = document.createElement("div");
      empty.className = "empty";
      empty.textContent = "Пока нет вкладок";
      itemFragment.append(empty);
    }
  }

  $("root-name").textContent = root?.title || "Выбранная папка";
  $("items").replaceChildren(itemFragment);
  $("contents").hidden = !activeId;
  $("ws-open").disabled = !liveMode || !activeId || activeId === liveWorkspace;
  await refreshLiveStatus();
  await refreshSyncStatus();
  if (activeId) {
    $("group-name").textContent = groups.find(g => g.id === activeId).title;
    $("group-count").textContent = activeNodes.length + " вкладок";
  }
  $("setup").hidden = true;
  $("create").hidden = true;
  $("workspace").hidden = false;
}

async function refreshSyncStatus() {
  const response = await chrome.runtime.sendMessage({type:"SYNC_STATUS"});
  if (response?.error) throw Error(response.error);
  syncEnabled = !!response.enabled;
  $("sync-enable").checked = syncEnabled;
  $("sync-restore").disabled = !(response.closedCount > 0);
  $("sync-info").textContent = "Недавно закрытых: " + response.closedCount;
}
async function refreshLiveStatus() {
  if (!liveMode || !windowId) {
    $("live-status").textContent = "Режим выключен";
    $("ws-home").disabled = true;
    return;
  }
  try {
    const response = await chrome.runtime.sendMessage({type:"WS_STATUS",windowId});
    if(response?.error) throw Error(response.error);
    liveWorkspace = response.active || "home";
    $("ws-home").disabled = liveWorkspace === "home";
    $("ws-open").disabled = !selectedGroupId || selectedGroupId === liveWorkspace;
    const label = liveWorkspace === "home" ? "Домашние вкладки" :
      lastGroupData.find(item=>item.group.id===liveWorkspace)?.group.title || "Группа";
    $("live-status").textContent = "Активно: " + label;
  } catch(e) { $("live-status").textContent = "Ошибка: " + e.message; }
}
async function requestWorkspace(groupId) {
  if (!liveMode || !windowId) throw Error("Сначала включи экспериментальный режим");
  $("ws-home").disabled = true;
  $("ws-open").disabled = true;
  status("Переключение рабочих пространств…");
  try {
    const response = await chrome.runtime.sendMessage({type:"WS_SWITCH",windowId,groupId});
    if(response?.error) throw Error(response.error);
    liveWorkspace = response.active;
    status("Переключение выполнено. Вкладки сохраняются в памяти браузера, но могут быть выгружены им.");
  } finally { await render(); }
}
function isYandexShareLink(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) return false;
    const parts = url.pathname.split("/").filter(Boolean);
    if (url.hostname === "ya.cc") return parts.length === 2 && parts[0] === "t" && /^[A-Za-z0-9_-]+$/.test(parts[1]);
    return url.hostname === "browser.yandex.ru" &&
      parts.length === 2 && parts[0] === "tab-groupings-share" &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(parts[1]);
  } catch { return false; }
}
function parseYandexHtml(html) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const title = doc.querySelector("main h1.title")?.textContent?.trim() ||
    doc.querySelector("h1")?.textContent?.trim();
  const entries = [...doc.querySelectorAll("ul.tabs li a.link[href]")].map(link => ({
    url: validUrl(link.getAttribute("href") || ""),
    title: link.querySelector("p.title")?.textContent?.trim() || ""
  })).filter(item => item.url);
  if (!title || !entries.length) throw new Error("Не удалось найти название или вкладки. Проверь, что это страница опубликованной группы Яндекс Браузера.");
  if (entries.length > 500) throw new Error("Слишком много вкладок для одного импорта");
  return { name: title, tabs: entries };
}
function showImportPreview(group) {
  importedPreview = group;
  $("import-name").value = group.name;
  $("import-urls").value = group.tabs.map(tab => tab.url).join("\n");
  const box = $("preview-items"); box.replaceChildren();
  for (const tab of group.tabs) {
    const row = document.createElement("div"); row.className = "preview-row";
    const name = document.createElement("strong"); name.textContent = tab.title || new URL(tab.url).hostname;
    const url = document.createElement("small"); url.textContent = tab.url;
    row.append(name,url); box.append(row);
  }
  $("import-preview").hidden = false;
  status("Найдено вкладок: "+group.tabs.length+". Проверь список и нажми «Создать группу из списка».");
}
function resetGroupForm() {
  importedPreview = null;
  for (const id of ["new-name", "yandex-link", "import-html", "import-name", "import-urls"]) {
    $(id).value = "";
  }
  $("import-preview").hidden = true;
  $("preview-items").replaceChildren();
  $("manual-import").open = false;
  $("blank-form").hidden = false;
  $("import-form").hidden = true;
  document.querySelectorAll("[data-mode]").forEach(button => {
    button.classList.toggle("selected", button.dataset.mode === "blank");
  });
}
function showCreate() {
  ++renderVersion;
  resetGroupForm();
  $("workspace").hidden=true; $("setup").hidden=true; $("create").hidden=false; status("");
}
async function createGroup(name, urls=[]) {
  name = name.trim();
  if (!name) throw Error("Укажи название группы");
  if (!rootId) throw Error("Сначала выбери корневую папку");
  groupMutationInProgress = true;
  let folder;
  let importError = null;
  try {
    folder = await chrome.bookmarks.create({parentId:rootId,title:name});
    for (const entry of urls) {
      const url = typeof entry === "string" ? entry : entry.url;
      const title = typeof entry === "string" ? new URL(url).hostname : entry.title || new URL(url).hostname;
      try {
        await chrome.bookmarks.create({parentId:folder.id,title,url});
      } catch (error) {
        importError = error;
        break;
      }
    }
  } finally {
    groupMutationInProgress = false;
  }
  if (folder) {
    selectedGroupId = folder.id;
    await chrome.storage.local.set({[SELECTED_KEY]:folder.id});
  }
  await render();
  if (importError) status("Часть ссылок не импортирована: " + importError.message, true);
}

$("refresh").addEventListener("click",()=>render().catch(e=>status(e.message,true)));
$("choose-root").addEventListener("click",()=>showSetup().catch(e=>status(e.message,true)));
$("save-root").addEventListener("click",async()=>{rootId=$("root").value;await chrome.storage.local.set({[ROOT_KEY]:rootId});selectedGroupId=null;await chrome.storage.local.remove(SELECTED_KEY);await render();});
$("new-group").addEventListener("click",showCreate);
$("sync-enable").addEventListener("change", async () => {
  const checked = $("sync-enable").checked;
  try {
    const response = await chrome.runtime.sendMessage({type:"SYNC_SET",enabled:checked});
    if(response?.error) throw Error(response.error);
    await refreshSyncStatus();
    status(checked ? "Синхронизация включена. Проверь на тестовой группе." : "Синхронизация выключена.");
  } catch(e) {
    await refreshSyncStatus().catch(console.warn);
    status(e.message,true);
  }
});
$("sync-restore").addEventListener("click",async()=>{
  try {
    const response=await chrome.runtime.sendMessage({type:"SYNC_RESTORE",windowId});
    if(response?.error)throw Error(response.error);
    if (response.folderId) {
      selectedGroupId=response.folderId;
      await chrome.storage.local.set({[SELECTED_KEY]:selectedGroupId});
    }
    await render();
    status("Вкладка и закладка восстановлены.");
  } catch(e){status(e.message,true);}
});
$("live-enable").addEventListener("change", async () => {
  liveMode = $("live-enable").checked;
  await chrome.storage.local.set({"bw.liveModeEnabled":liveMode});
  await refreshLiveStatus();
  await render();
});
$("ws-home").addEventListener("click",()=>requestWorkspace("home").catch(e=>status(e.message,true)));
$("ws-open").addEventListener("click",()=>requestWorkspace(selectedGroupId).catch(e=>status(e.message,true)));

$("all-groups-toggle").addEventListener("click", () => {
  allGroupsExpanded = !allGroupsExpanded;
  $("all-groups-panel").hidden = !allGroupsExpanded;
  $("all-groups-toggle").setAttribute("aria-expanded", String(allGroupsExpanded));
  $("all-chevron").replaceChildren(icon(allGroupsExpanded ? "chevron-up" : "chevron-down"));
  if (allGroupsExpanded) {
    renderAllGroups();
    $("group-search").focus();
  }
});
$("group-search").addEventListener("input", renderAllGroups);
document.querySelectorAll("[data-icon]").forEach(node => {
  const name = node.dataset.icon;
  node.replaceChildren(icon(name));
});
async function addBookmarkToGroup(url, title) {
  if (!selectedGroupId) throw Error("Сначала выбери группу");
  const normalized = validUrl(url);
  if (!normalized) throw Error("Укажи корректный HTTP(S)-адрес");
  await chrome.bookmarks.create({ parentId:selectedGroupId, url:normalized, title:title || new URL(normalized).hostname });
  await render();
  status("Ссылка добавлена");
}
$("add-url-button").addEventListener("click",async()=>{
  try{ await addBookmarkToGroup($("add-url").value); $("add-url").value=""; }
  catch(e){status(e.message,true);}
});
$("add-current").addEventListener("click",async()=>{
  try{
    const [tab]=await chrome.tabs.query({active:true,lastFocusedWindow:true});
    if(!tab || !validUrl(tab.url)) throw Error("Текущую страницу нельзя добавить: нужен сайт с HTTP(S)");
    await addBookmarkToGroup(tab.url, tab.title || new URL(tab.url).hostname);
  } catch(e){status(e.message,true);}
});
$("fetch-yandex").addEventListener("click",async()=>{
  try{
    const link=$("yandex-link").value.trim();
    if(!isYandexShareLink(link)) throw Error("Вставь ссылку ya.cc/t/... или browser.yandex.ru/tab-groupings-share/...");
    status("Загрузка опубликованной группы…");
    const controller = new AbortController();
    const timeout = setTimeout(()=>controller.abort(),12000);
    let response;
    try { response=await fetch(link,{credentials:"omit",signal:controller.signal}); }
    finally {clearTimeout(timeout);}
    if(!response.ok) throw Error("Яндекс вернул HTTP "+response.status);
    if (!isYandexShareLink(response.url) || new URL(response.url).hostname !== "browser.yandex.ru") throw Error("Короткая ссылка ведёт не на опубликованную группу Яндекс Браузера");
    const html=await response.text();
    if(html.length>3000000) throw Error("Слишком большой ответ сервера");
    showImportPreview(parseYandexHtml(html));
  } catch(e) {status("Не удалось прочитать ссылку: "+e.message+". Можно вставить HTML страницы ниже.",true);}
});
$("parse-html").addEventListener("click",()=>{
  try {
    const html=$("import-html").value;
    if(!html.trim()) throw Error("Вставь HTML-код страницы Яндекса");
    if(html.length>3000000) throw Error("Слишком большой HTML");
    showImportPreview(parseYandexHtml(html));
  } catch(e){ status(e.message,true); }
});
$("back").addEventListener("click",()=>render().catch(e=>status(e.message,true)));
$("create-group").addEventListener("click",()=>createGroup($("new-name").value).catch(e=>status(e.message,true)));
$("import-group").addEventListener("click",async()=>{
  try {
    const raw=$("import-urls").value.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
    if(!raw.length) throw Error("Вставь адреса страниц, по одному на строку");
    const urls=raw.map(validUrl);
    if(urls.some(x=>!x)) throw Error("В списке есть некорректные URL. Разрешены только HTTP(S)");
    const tabs = importedPreview && importedPreview.tabs.length === urls.length &&
      importedPreview.tabs.every((item,i)=>item.url === urls[i]) ? importedPreview.tabs : urls;
    await createGroup($("import-name").value,tabs);
    resetGroupForm();
    status("Импортировано вкладок: " + urls.length);
  }catch(e){status(e.message,true);}
});
document.querySelectorAll("[data-mode]").forEach(button=>{
  button.addEventListener("click",()=>{
    const importing=button.dataset.mode==="import";
    $("blank-form").hidden=importing; $("import-form").hidden=!importing;
    document.querySelectorAll("[data-mode]").forEach(b=>b.classList.toggle("selected",b===button));
  });
});
function onBookmarksChanged() {
  if (!groupMutationInProgress) render().catch(console.warn);
}
chrome.bookmarks.onCreated.addListener(onBookmarksChanged);
chrome.bookmarks.onRemoved.addListener(onBookmarksChanged);
chrome.bookmarks.onChanged.addListener(onBookmarksChanged);
chrome.bookmarks.onMoved.addListener(onBookmarksChanged);
(async()=>{
  const saved=await chrome.storage.local.get([ROOT_KEY,SELECTED_KEY,"bw.liveModeEnabled"]);
  rootId=saved[ROOT_KEY]||null;
  selectedGroupId=saved[SELECTED_KEY]||null;
  liveMode=!!saved["bw.liveModeEnabled"];
  $("live-enable").checked=liveMode;
  const w=await chrome.windows.getCurrent();
  windowId=w?.id;
  await render();
})().catch(e=>status(e.message,true));
