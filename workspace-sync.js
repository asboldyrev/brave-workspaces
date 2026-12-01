// v0.5 optional synchronization of live shared-group tabs and bookmarks.
// Does not process home tabs, pinned tabs, or tab/window moves initiated by the switcher.
const SYNC_OPT="bw.syncEnabled";
const UNDO_KEY="bw.closedJournal";
const MAX_UNDO=50;
function isWebUrl(url) {try{return ["http:","https:"].includes(new URL(url).protocol)}catch{return false}}
async function syncOn(){return !!(await chrome.storage.local.get(SYNC_OPT))[SYNC_OPT]}
async function groupForWindow(s,windowId) {
  const w=s.windows[windowId];
  if(!w || w.active==="home" || s.holdingId===windowId) return null;
  const rootId=(await chrome.storage.local.get("bw.rootFolderId"))["bw.rootFolderId"];
  if(!rootId)return null;
  try {
    const [folder]=await chrome.bookmarks.get(w.active);
    return folder?.parentId===rootId && !folder.url ? folder.id : null;
  }catch{return null}
}
function linkedId(s,tabId){return s.links?.[tabId]?.bookmarkId}
async function groupNodes(groupId) {
  return (await chrome.bookmarks.getChildren(groupId)).filter(n=>!!n.url);
}
async function linkExisting(s,groupId,tabId,tab,skipCreate=false) {
  if(!isWebUrl(tab.url) || tab.pinned || tab.incognito)return false;
  s.links ||= {};
  const old=s.links[tabId];
  if(old?.groupId===groupId)return true;
  const nodes=await groupNodes(groupId);
  const used=new Set(Object.values(s.links).filter(v=>v.groupId===groupId).map(v=>v.bookmarkId));
  const found=nodes.find(n=>n.url===tab.url && !used.has(n.id));
  if(found) {
    s.links[tabId]={groupId,bookmarkId:found.id};
    return true;
  }
  if(skipCreate)return false;
  const saved=await chrome.bookmarks.create({parentId:groupId,url:tab.url,title:tab.title||new URL(tab.url).hostname});
  s.links[tabId]={groupId,bookmarkId:saved.id};
  return true;
}
// Called during workspace transfer, while the serialize queue excludes observers.
async function syncGroupOpened(s,groupId,ids) {
  if(!await syncOn())return;
  s.links ||= {};
  for(const id of ids) {
    const tab=await safeTab(id);
    if(tab) await linkExisting(s,groupId,id,tab,true);
  }
}
async function syncAdoptTab(tabId) {
  if(!await syncOn())return;
  const tab=await safeTab(tabId);
  if(!tab || !isWebUrl(tab.url) || tab.pinned || tab.incognito)return;
  const s=await readEngine();
  const groupId=await groupForWindow(s,tab.windowId);
  if(!groupId)return;
  if(s.links?.[tabId]?.groupId===groupId)return;
  // Do not guess identity for an existing tab whose URL has changed before
  // explicit mapping: only adopt brand-new tabs or match an unused bookmark URL.
  const allowed=s.groups[groupId]?.includes(tabId);
  if(!allowed)return;
  if(await linkExisting(s,groupId,tabId,tab))await saveEngine(s);
}
// Chrome does not expose a reliable "restored by Ctrl+Shift+T" flag.
// Match a newly appearing tab against the closed-tab journal by exact URL.
// The browser creates/restores the real tab; we only restore its group identity.
async function reconcileClosedEntry(tab, groupId, state) {
  if (!isWebUrl(tab.url)) return false;
  const journal = (await chrome.storage.local.get(UNDO_KEY))[UNDO_KEY] || [];
  const found = journal.findIndex(item => item.url === tab.url);
  if (found < 0) return false;
  const item = journal[found];
  if (groupId) {
    // When the URL already exists as an unused bookmark, reuse it rather
    // than creating a second identical bookmark.
    await linkExisting(state, groupId, tab.id, tab);
    if (!state.links?.[tab.id]) return false;
  }
  // Home workspaces do not have bookmarks. The real restored tab stays in
  // its window, and the obsolete journal entry must not remain actionable.
  journal.splice(found, 1);
  await chrome.storage.local.set({[UNDO_KEY]: journal});
  return true;
}
async function syncTabUpdated(tabId) {
  if(!await syncOn())return;
  const tab=await safeTab(tabId);
  if(!tab || tab.incognito || tab.pinned)return;
  const s=await readEngine();
  if(s.detached?.[tabId])return;
  const ref=s.links?.[tabId];
  if(ref) {
    if(!isWebUrl(tab.url))return;
    let node;try{[node]=await chrome.bookmarks.get(ref.bookmarkId)}catch{return}
    if(!node || node.parentId!==ref.groupId)return;
    const update={};
    if(tab.url!==node.url)update.url=tab.url;
    if(tab.title && tab.title!==node.title)update.title=tab.title;
    if(Object.keys(update).length)await chrome.bookmarks.update(node.id,update);
  } else {
    const groupId=await groupForWindow(s,tab.windowId);
    if(!groupId) {
      // The home workspace has no bookmark folder, but ordinary browser
      // restoration should still remove its entry from our fallback journal.
      if(s.windows[tab.windowId]?.active==="home" && s.holdingId!==tab.windowId) {
        await reconcileClosedEntry(tab,null,s);
      }
      return;
    }
    s.groups[groupId] ||= [];
    // A user-added or restored tab belongs to the active shared group.
    if(!s.groups[groupId].includes(tabId))s.groups[groupId].push(tabId);
    const restored=await reconcileClosedEntry(tab,groupId,s);
    if(!restored)await linkExisting(s,groupId,tabId,tab);
    await saveEngine(s);
  }
}
async function syncTabClosed(tabId,info) {
  const s=await readEngine();
  if(s.detached?.[tabId]){
    delete s.detached[tabId];
    await saveEngine(s);
    return;
  }
  const link=s.links?.[tabId];
  if(!link)return;
  delete s.links[tabId];
  s.groups[link.groupId]=(s.groups[link.groupId]||[]).filter(id=>id!==tabId);
  await saveEngine(s);
  // A window closing is not a request to delete bookmarks, nor is losing
  // a tab because the holding window was accidentally closed.
  if(info.isWindowClosing || !await syncOn())return;
  let node;try{[node]=await chrome.bookmarks.get(link.bookmarkId)}catch{return}
  if(!node || node.parentId!==link.groupId)return;
  const journal=(await chrome.storage.local.get(UNDO_KEY))[UNDO_KEY]||[];
  const item={folderId:link.groupId,url:node.url,title:node.title,index:node.index,at:Date.now()};
  // Journal is durable *before* removing a synchronized bookmark.
  await chrome.storage.local.set({[UNDO_KEY]:[item,...journal].slice(0,MAX_UNDO)});
  await chrome.bookmarks.remove(node.id);
}
async function syncReorder(windowId) {
  if(!await syncOn())return;
  const s=await readEngine();
  const groupId=await groupForWindow(s,windowId);
  if(!groupId)return;
  const tabs=(await chrome.tabs.query({windowId})).filter(t=>s.links?.[t.id]?.groupId===groupId);
  if(!tabs.length)return;
  const children=await chrome.bookmarks.getChildren(groupId);
  // Nested folders must be ignored, not displaced. A later revision can
  // implement stable bookmark-only slots; skip reordering when folders exist.
  if(children.some(node=>!node.url))return;
  const bookmarks=children;
  // Preserve bookmarks not represented by open tabs; do not delete them.
  // Do not generate spurious onMoved events when order is already correct.
  let index=0;
  for(const tab of tabs) {
    const id=s.links[tab.id].bookmarkId;
    if(bookmarks.some(n=>n.id===id)) {
      const current=(await chrome.bookmarks.get(id))[0];
      if(current.index===index) { index++; continue; }
      bookmarkReconcileIgnoreMove(id);
      try {
        await chrome.bookmarks.move(id,{parentId:groupId,index});
      } catch(error) {
        ignoredBookmarkMoves.delete(id);
        throw error;
      }
      index++;
    }
  }
}
async function restoreLastClosed(windowId) {
  const journal=(await chrome.storage.local.get(UNDO_KEY))[UNDO_KEY]||[];
  if(!journal.length)throw Error("Нет недавно закрытых вкладок");
  if(!Number.isInteger(windowId) || !await normalWindow(windowId))throw Error("Не найдено окно Brave для восстановления");
  const [item,...rest]=journal;
  const state=await readEngine();
  const activeGroup=await groupForWindow(state,windowId);
  // In an active shared workspace the restored tab belongs to that group;
  // from home, keep a fallback bookmark in its original saved group.
  const target=activeGroup || item.folderId;
  const [folder]=await chrome.bookmarks.get(target);
  const rootId=(await chrome.storage.local.get("bw.rootFolderId"))["bw.rootFolderId"];
  if(!folder || folder.parentId!==rootId || folder.url)throw Error("Группа восстановления недоступна");
  let bookmark=null;
  let tab=null;
  try {
    bookmark=await chrome.bookmarks.create({
      parentId:target,title:item.title,url:item.url,
      ...(target===item.folderId?{index:item.index}:{})
    });
    tab=await chrome.tabs.create({windowId,url:item.url,active:true});
    if(activeGroup) {
      state.links ||= {};
      state.links[tab.id]={groupId:activeGroup,bookmarkId:bookmark.id};
      state.groups[activeGroup] ||= [];
      if(!state.groups[activeGroup].includes(tab.id))state.groups[activeGroup].push(tab.id);
      await saveEngine(state);
    }
    // Consume only after both bookmark and actual tab were created.
    await chrome.storage.local.set({[UNDO_KEY]:rest});
    return {bookmarkId:bookmark.id,folderId:target,tabId:tab.id};
  } catch(error) {
    // The journal remains available if opening the tab fails. Never
    // remove the recovered bookmark on an uncertain partial failure.
    throw error;
  }
}
chrome.tabs.onUpdated.addListener((tabId,change)=>{
  if(change.url!==undefined || change.title!==undefined)
    serialize(()=>syncTabUpdated(tabId));
});
chrome.tabs.onCreated.addListener(tab=>{
  // Restored tabs can be born with a pending/blank URL. onUpdated below
  // will adopt them as soon as the real URL becomes available.
  serialize(()=>syncTabUpdated(tab.id));
});
chrome.tabs.onRemoved.addListener((tabId,info)=>serialize(()=>syncTabClosed(tabId,info)));
chrome.tabs.onMoved.addListener((tabId,info)=>serialize(()=>syncReorder(info.windowId)));
chrome.runtime.onMessage.addListener((msg,sender,respond)=>{
  if(!["SYNC_RESTORE","SYNC_STATUS","SYNC_SET"].includes(msg.type))return;
  serialize(async()=>{
    if(msg.type==="SYNC_SET"){
      await chrome.storage.local.set({[SYNC_OPT]:!!msg.enabled});
      if(msg.enabled) {
        const s=await readEngine();
        for(const [id,w] of Object.entries(s.windows)){
          if(w.active==="home")continue;
          for(const tabId of s.groups[w.active]||[]){
            const tab=await safeTab(tabId);
            if(tab)await linkExisting(s,w.active,tabId,tab,true);
          }
        }
        await saveEngine(s);
      }
    }
    if(msg.type==="SYNC_RESTORE")return restoreLastClosed(msg.windowId);
    const settings=await chrome.storage.local.get([SYNC_OPT,UNDO_KEY]);
    return {enabled:!!settings[SYNC_OPT],closedCount:(settings[UNDO_KEY]||[]).length};
  }).then(respond,error=>respond({error:error.message||String(error)}));
  return true;
});
