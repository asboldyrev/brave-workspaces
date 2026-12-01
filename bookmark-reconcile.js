// Bookmark -> live-tab reconciliation (v0.6 preview).
// All mutations run in the same serialized queue as tab events and switching.
// External deletion NEVER calls chrome.tabs.remove: unsaved page state wins.
const ignoredBookmarkMoves = new Set();
function bookmarkReconcileIgnoreMove(bookmarkId) {
  ignoredBookmarkMoves.add(bookmarkId);
}
async function groupFolder(id) {
  const root=(await chrome.storage.local.get("bw.rootFolderId"))["bw.rootFolderId"];
  if(!root || !id)return null;
  try {
    const [node]=await chrome.bookmarks.get(id);
    return node && !node.url && node.parentId===root ? node : null;
  }catch{return null;}
}
async function groupOwner(state,id) {
  for(const [wid,w] of Object.entries(state.windows)){
    if(w.active===id && await normalWindow(Number(wid)))return Number(wid);
  }
  return null;
}
function findLiveLink(state,bookmarkId) {
  return Object.entries(state.links||{}).find(([_,ref])=>ref.bookmarkId===bookmarkId);
}
function removeTrackedId(state,groupId,tabId) {
  state.groups[groupId]=(state.groups[groupId]||[]).filter(id=>id!==tabId);
}
async function externalBookmarkCreated(bookmark) {
  if(!await syncOn() || !bookmark?.url || !isWebUrl(bookmark.url))return;
  const group=await groupFolder(bookmark.parentId);
  if(!group)return;
  const s=await readEngine();
  if(findLiveLink(s,bookmark.id))return; // Own creation, or already represented.
  const owner=await groupOwner(s,group.id);
  if(!owner)return; // No live owner: bookmark materializes next time group opens.
  const tab=await chrome.tabs.create({windowId:owner,url:bookmark.url,active:false});
  s.groups[group.id] ||= [];
  s.groups[group.id].push(tab.id);
  s.links ||= {};
  s.links[tab.id]={groupId:group.id,bookmarkId:bookmark.id};
  await saveEngine(s);
}
async function externalBookmarkChanged(id,change) {
  if(!await syncOn() || !Object.prototype.hasOwnProperty.call(change,"url"))return;
  const s=await readEngine();
  const linked=findLiveLink(s,id);
  if(!linked)return;
  const [tabId]=linked;
  const tab=await safeTab(Number(tabId));
  if(!tab || !isWebUrl(change.url))return;
  // URL navigation is deliberate. Title-only bookmark edits are not a reason
  // to navigate away or reload a live document.
  if(tab.url!==change.url)await chrome.tabs.update(Number(tabId),{url:change.url});
}
async function externalBookmarkRemoved(id,node) {
  if(!await syncOn())return;
  const s=await readEngine();
  let changed=false;
  s.detached ||= {};
  for(const [tabId,ref] of Object.entries(s.links||{})){
    if(ref.bookmarkId!==id && ref.groupId!==id)continue;
    delete s.links[tabId];
    s.detached[tabId]=true; // Avoid re-creating deleted bookmark on next navigation.
    removeTrackedId(s,ref.groupId,Number(tabId));
    changed=true;
  }
  if(changed)await saveEngine(s);
}
async function externalBookmarkMoved(id,info) {
  if(!await syncOn())return;
  const s=await readEngine();
  const entry=findLiveLink(s,id);
  // A move within the same folder only changes tab order.
  if(info.parentId===info.oldParentId){
    if(!entry)return;
    const group=await groupFolder(info.parentId);
    if(!group)return;
    const owner=await groupOwner(s,group.id);
    if(!owner)return; // Reorder only when live group is in a normal window.
    const children=(await chrome.bookmarks.getChildren(group.id)).filter(n=>n.url);
    const order=new Map(children.map((n,i)=>[n.id,i]));
    const linked=(await chrome.tabs.query({windowId:owner}))
      .filter(t=>s.links?.[t.id]?.groupId===group.id)
      .sort((a,b)=>(order.get(s.links[a.id].bookmarkId)??999999)-(order.get(s.links[b.id].bookmarkId)??999999));
    // Keep unrelated/pinned tabs in place. Move the known group tabs relative
    // to each other; tab move observers will converge to the same order.
    const allTabs=await chrome.tabs.query({windowId:owner});
    let index=allTabs.filter(tab=>tab.pinned).length;
    for(const tab of linked)await chrome.tabs.move(tab.id,{windowId:owner,index:index++});
    return;
  }
  if(!entry)return;
  const [tabId,ref]=entry;
  const destination=await groupFolder(info.parentId);
  if(!destination){
    // Bookmark moved outside our root: leave its live tab untouched.
    delete s.links[tabId];
    s.detached ||= {};
    s.detached[tabId]=true;
    removeTrackedId(s,ref.groupId,Number(tabId));
    await saveEngine(s);
    return;
  }
  if(ref.groupId===destination.id)return;
  const tab=await safeTab(Number(tabId));
  removeTrackedId(s,ref.groupId,Number(tabId));
  s.groups[destination.id] ||= [];
  if(!tab){
    delete s.links[tabId];
    await saveEngine(s);
    return;
  }
  const owner=await groupOwner(s,destination.id);
  const target=owner || await ensureHolding(s);
  if(tab.windowId!==target){
    await ensureWindowKeeper(tab.windowId,[tab.id]);
    await chrome.tabs.move(tab.id,{windowId:target,index:-1});
  }
  s.groups[destination.id].push(Number(tabId));
  s.links[tabId]={groupId:destination.id,bookmarkId:id};
  await saveEngine(s);
}
chrome.bookmarks.onCreated.addListener((id,bookmark)=>{
  serialize(()=>externalBookmarkCreated(bookmark));
});
chrome.bookmarks.onChanged.addListener((id,change)=>{
  serialize(()=>externalBookmarkChanged(id,change));
});
chrome.bookmarks.onRemoved.addListener((id,info)=>{
  serialize(()=>externalBookmarkRemoved(id,info.node));
});
chrome.bookmarks.onMoved.addListener((id,info)=>{
  if(ignoredBookmarkMoves.delete(id))return; // Echo from tab -> bookmark reorder.
  serialize(()=>externalBookmarkMoved(id,info));
});
