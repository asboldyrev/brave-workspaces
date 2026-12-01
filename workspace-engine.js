// Experimental live-workspace switcher. Never deletes bookmarks or browser tabs.
// Runtime IDs live only in storage.session; invalid after browser restart.
const ENGINE_KEY = "bw.engine.v1";
let operation = Promise.resolve();
const serialize = task => {
  const next = operation.then(task);
  operation = next.catch(error => console.error("Workspace operation failed", error));
  return next;
};
async function readEngine() {
  const values = await chrome.storage.session.get(ENGINE_KEY);
  return values[ENGINE_KEY] || { holdingId: null, windows: {}, groups: {}, links: {} };
}
async function saveEngine(state) { await chrome.storage.session.set({[ENGINE_KEY]: state}); }
async function safeTab(id) { try { return await chrome.tabs.get(id); } catch { return null; } }
async function normalWindow(id) {
  try {
    const w=await chrome.windows.get(id);
    return w.type === "normal" && !w.incognito;
  } catch { return false; }
}
async function visibleTabs(windowId) {
  return (await chrome.tabs.query({windowId})).filter(t=>!t.pinned && !t.url?.startsWith("chrome-extension:"));
}
async function ensureHolding(state) {
  if (state.holdingId && await normalWindow(state.holdingId)) return state.holdingId;
  // A real minimized normal window; never remove this window automatically.
  const holding=await chrome.windows.create({url:"about:blank",focused:false,state:"minimized",type:"normal"});
  state.holdingId=holding.id;
  return holding.id;
}
async function moveExisting(ids, windowId, holdingId) {
  const live=[];
  for(const id of ids) {
    const tab=await safeTab(id);
    if (!tab || tab.incognito || tab.pinned) continue;
    if (tab.windowId !== windowId && tab.windowId !== holdingId) continue;
    if (tab.windowId !== windowId) {
      await chrome.tabs.move(id,{windowId,index:-1});
    }
    live.push(id);
  }
  return live;
}
async function ensureWindowKeeper(windowId, departingIds) {
  // Moving ALL tabs closes a window even when there were dozens of tabs.
  // Leave one untouched tab behind before starting any transfer.
  const tabs=await chrome.tabs.query({windowId});
  const leaving=new Set(departingIds);
  if (!tabs.some(tab=>!leaving.has(tab.id))) {
    const keeper=await chrome.tabs.create({windowId,url:"about:blank",active:false});
    return keeper.id;
  }
  return null;
}
async function leaveActive(state, windowId) {
  const w=state.windows[windowId];
  if (!w) return;
  const from=w.active;
  const live=await visibleTabs(windowId);
  // A blank keeper stays behind; do not adopt internal pages into a workspace.
  // A tab detached by an external bookmark deletion must not be re-adopted
  // as a group member during the next workspace switch.
  const ids=live.filter(t=>t.url && /^(https?:|file:)/.test(t.url)
    && !state.detached?.[t.id]).map(t=>t.id);
  if (from==="home") w.home=ids;
  else state.groups[from]=ids;
  if (ids.length) {
    const holdingId=await ensureHolding(state);
    await ensureWindowKeeper(windowId,ids);
    await moveExisting(ids,holdingId,windowId);
  }
}
async function restoreHome(state, windowId) {
  const w=state.windows[windowId];
  const ids=await moveExisting(w.home || [],windowId,state.holdingId);
  // Avoid leaving a blank keeper in the foreground when real tabs exist.
  if(ids.length) await chrome.tabs.update(ids[0],{active:true});
  w.active="home";
}
async function restoreGroup(state, groupId, windowId) {
  let ids=(state.groups[groupId] || []).filter(Boolean);
  ids=await moveExisting(ids,windowId,state.holdingId);
  if(!ids.length) {
    const [folder]=await chrome.bookmarks.get(groupId);
    const rootId=(await chrome.storage.local.get("bw.rootFolderId"))["bw.rootFolderId"];
    if(!folder || folder.parentId!==rootId || folder.url) throw new Error("Группа не находится в выбранной папке");
    const bookmarks=(await chrome.bookmarks.getChildren(groupId)).filter(n=>n.url && /^https?:/.test(n.url));
    for (const bookmark of bookmarks) {
      const t=await chrome.tabs.create({windowId,url:bookmark.url,active:false});
      ids.push(t.id);
      // Exact identity: first opening from bookmarks must not rely on URL
      // matching (duplicate URLs can appear multiple times in one group).
      state.links ||= {};
      state.links[t.id]={groupId,bookmarkId:bookmark.id};
    }
  }
  state.groups[groupId]=ids;
  // A browser window may have been closed while its group was parked;
  // stale tab IDs must not block recreating bookmark-backed tabs.
  state.links ||= {};
  for(const [tabId,ref] of Object.entries(state.links)){
    if(ref.groupId===groupId && !await safeTab(Number(tabId)))delete state.links[tabId];
  }
  // Link existing physical tabs to their exact bookmarks first. New bookmarks
  // created while the group was parked then become tabs without reloading any
  // already-open pages or duplicating equal URLs.
  await syncGroupOpened(state,groupId,ids);
  if(await syncOn()) {
    const bookmarks=(await chrome.bookmarks.getChildren(groupId)).filter(n=>isWebUrl(n.url));
    state.links ||= {};
    const represented=new Set(Object.values(state.links)
      .filter(ref=>ref.groupId===groupId).map(ref=>ref.bookmarkId));
    for(const bookmark of bookmarks){
      if(represented.has(bookmark.id))continue;
      const t=await chrome.tabs.create({windowId,url:bookmark.url,active:false});
      ids.push(t.id);
      state.links[t.id]={groupId,bookmarkId:bookmark.id};
    }
    state.groups[groupId]=ids;
  }
  state.windows[windowId].active=groupId;
  if(ids.length) await chrome.tabs.update(ids[0],{active:true});
}
async function switchWorkspace({windowId,groupId}) {
  if(!await normalWindow(windowId)) throw new Error("Открой обычное окно Brave");
  const rootId=(await chrome.storage.local.get("bw.rootFolderId"))["bw.rootFolderId"];
  if(groupId!=="home") {
    const [folder]=await chrome.bookmarks.get(groupId);
    if(folder.parentId!==rootId || folder.url) throw new Error("Группа не принадлежит выбранному каталогу");
  }
  const state=await readEngine();
  if (state.holdingId === windowId) throw new Error("Нельзя переключать служебное окно");
  let w=state.windows[windowId];
  if(!w) {
    w={active:"home",home:(await visibleTabs(windowId)).filter(t=>t.url && /^(https?:|file:)/.test(t.url)).map(t=>t.id)};
    state.windows[windowId]=w;
  }
  if(w.active===groupId) return {active:w.active,holdingId:state.holdingId};
  // A group has one physical owner; return the previous owner's window home first.
  if(groupId!=="home") {
    for(const [ownerId,owner] of Object.entries(state.windows)) {
      if(Number(ownerId)!==windowId && owner.active===groupId) {
        if(await normalWindow(Number(ownerId))) {
          await leaveActive(state,Number(ownerId));
          await restoreHome(state,Number(ownerId));
        } else owner.active="home";
      }
    }
  }
  try {
    await leaveActive(state,windowId);
    if(groupId==="home") await restoreHome(state,windowId);
    else await restoreGroup(state,groupId,windowId);
  } finally {
    // Persist the partial map even on failure, so that tabs are recoverable
    // through the holding window rather than silently losing their identity.
    await saveEngine(state);
  }
  return {active:state.windows[windowId].active,holdingId:state.holdingId};
}
async function statusWorkspace(windowId) {
  const state=await readEngine();
  return {active:state.windows[windowId]?.active || "home",holdingId:state.holdingId,initialized:!!state.windows[windowId]};
}
chrome.runtime.onMessage.addListener((message,sender,sendResponse)=>{
  if(!["WS_STATUS","WS_SWITCH"].includes(message.type)) return;
  const handler=message.type==="WS_STATUS"
    ? statusWorkspace(message.windowId)
    : serialize(()=>switchWorkspace(message));
  handler.then(sendResponse,error=>sendResponse({error:error.message||String(error)}));
  return true;
});
// Never delete tabs or bookmarks when a browser window is closed.
// The session cache can be discarded/rebuilt on next activation.
chrome.windows.onRemoved.addListener(windowId=>{
  serialize(async()=>{
    const s=await readEngine();
    delete s.windows[windowId];
    if(s.holdingId===windowId) { s.holdingId=null; s.groups={}; }
    await saveEngine(s);
  });
});
