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
async function syncTabUpdated(tabId) {
  if(!await syncOn())return;
  const tab=await safeTab(tabId);
  if(!tab || tab.incognito || tab.pinned)return;
  const s=await readEngine();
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
    if(!groupId)return;
    s.groups[groupId] ||= [];
    // A user-added tab in an active shared workspace belongs to it.
    if(!s.groups[groupId].includes(tabId))s.groups[groupId].push(tabId);
    await linkExisting(s,groupId,tabId,tab);
    await saveEngine(s);
  }
}
async function syncTabClosed(tabId,info) {
  const s=await readEngine();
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
  let index=0;
  for(const tab of tabs) {
    const id=s.links[tab.id].bookmarkId;
    if(bookmarks.some(n=>n.id===id)) {
      await chrome.bookmarks.move(id,{parentId:groupId,index});
      index++;
    }
  }
}
async function restoreLastClosed() {
  const journal=(await chrome.storage.local.get(UNDO_KEY))[UNDO_KEY]||[];
  if(!journal.length)throw Error("Нет недавно закрытых вкладок");
  const [item,...rest]=journal;
  const [folder]=await chrome.bookmarks.get(item.folderId);
  const rootId=(await chrome.storage.local.get("bw.rootFolderId"))["bw.rootFolderId"];
  if(!folder || folder.parentId!==rootId || folder.url)throw Error("Исходная группа больше не доступна");
  const created=await chrome.bookmarks.create({parentId:item.folderId,title:item.title,url:item.url,index:item.index});
  await chrome.storage.local.set({[UNDO_KEY]:rest});
  return {bookmarkId:created.id,folderId:item.folderId};
}
chrome.tabs.onUpdated.addListener((tabId,change)=>{
  if(change.url!==undefined || change.title!==undefined)
    serialize(()=>syncTabUpdated(tabId));
});
chrome.tabs.onCreated.addListener(tab=>{
  if(isWebUrl(tab.url))serialize(()=>syncTabUpdated(tab.id));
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
    if(msg.type==="SYNC_RESTORE")return restoreLastClosed();
    const settings=await chrome.storage.local.get([SYNC_OPT,UNDO_KEY]);
    return {enabled:!!settings[SYNC_OPT],closedCount:(settings[UNDO_KEY]||[]).length};
  }).then(respond,error=>respond({error:error.message||String(error)}));
  return true;
});
