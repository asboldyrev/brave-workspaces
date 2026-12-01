const $ = id => document.getElementById(id);
const ROOT_KEY = "bw.rootFolderId";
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
async function getGroups() {
  if (!rootId) return [];
  const children = await chrome.bookmarks.getChildren(rootId);
  return children.filter(n => !n.url);
}
async function render() {
  // A bookmark event can arrive while a previous render is awaiting an API call.
  // Only the latest render is allowed to update the DOM.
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

  const activeId = groups.some(g => g.id === selectedGroupId) ? selectedGroupId : null;
  let activeNodes = [];
  if (activeId) {
    // All network/API work finishes before any list node is replaced.
    activeNodes = (await chrome.bookmarks.getChildren(activeId)).filter(n => !!n.url);
  }
  if (version !== renderVersion) return;

  selectedGroupId = activeId;
  const groupFragment = document.createDocumentFragment();
  for (const {group, count} of groupData) {
    const button = document.createElement("button");
    button.className = "entry" + (activeId === group.id ? " active" : "");
    const label = document.createElement("span");
    label.className = "label";
    label.textContent = "▸ " + group.title;
    const counter = document.createElement("span");
    counter.className = "count";
    counter.textContent = String(count);
    button.append(label, counter);
    button.addEventListener("click", async () => {
      selectedGroupId = group.id;
      await render();
    });
    groupFragment.append(button);
  }

  const itemFragment = document.createDocumentFragment();
  if (activeId) {
    for (const node of activeNodes) {
      const button = document.createElement("button");
      button.className = "entry";
      button.title = node.url;
      const label = document.createElement("span");
      label.className = "label";
      label.textContent = "◦ " + (node.title || node.url);
      button.append(label);
      button.addEventListener("click", async () => {
        try {
          const response = await chrome.runtime.sendMessage({type:"OPEN_BOOKMARK",bookmarkId:node.id});
          if (response?.error) throw Error(response.error);
          status("Вкладка открыта");
        } catch(e) { status(e.message, true); }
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

  // Commit one coherent snapshot without awaits between DOM mutations.
  $("root-name").textContent = root?.title || "Выбранная папка";
  $("groups").replaceChildren(groupFragment);
  $("items").replaceChildren(itemFragment);
  $("contents").hidden = !activeId;
  if (activeId) {
    $("group-name").textContent = groups.find(g => g.id === activeId).title;
    $("group-count").textContent = activeNodes.length + " вкладок";
  }
  $("setup").hidden = true;
  $("create").hidden = true;
  $("workspace").hidden = false;
}

function isYandexShareLink(value) {
  try {
    const url = new URL(value);
    const parts = url.pathname.split("/").filter(Boolean);
    return url.protocol === "https:" &&
      url.hostname === "browser.yandex.ru" &&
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
function showCreate() {
  ++renderVersion;
  importedPreview = null;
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
  if (folder) selectedGroupId = folder.id;
  await render();
  if (importError) status("Часть ссылок не импортирована: " + importError.message, true);
}

$("refresh").addEventListener("click",()=>render().catch(e=>status(e.message,true)));
$("choose-root").addEventListener("click",()=>showSetup().catch(e=>status(e.message,true)));
$("save-root").addEventListener("click",async()=>{rootId=$("root").value;await chrome.storage.local.set({[ROOT_KEY]:rootId});selectedGroupId=null;await render();});
$("new-group").addEventListener("click",showCreate);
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
    if(!isYandexShareLink(link)) throw Error("Вставь корректную ссылку на группу browser.yandex.ru");
    status("Загрузка опубликованной группы…");
    const controller = new AbortController();
    const timeout = setTimeout(()=>controller.abort(),12000);
    let response;
    try { response=await fetch(link,{credentials:"omit",signal:controller.signal}); }
    finally {clearTimeout(timeout);}
    if(!response.ok) throw Error("Яндекс вернул HTTP "+response.status);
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
    status("Импортировано вкладок: "+urls.length); $("import-preview").hidden=true;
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
(async()=>{const saved=await chrome.storage.local.get(ROOT_KEY);rootId=saved[ROOT_KEY]||null;await render();})().catch(e=>status(e.message,true));
