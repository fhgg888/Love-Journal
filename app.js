"use strict";
const $ = id => document.getElementById(id);
const config = window.LOVE_CONFIG || {};
const base = (config.url || "").replace(/\/$/, "");
const bucket = "love-photos";
const uploaderById = Object.create(null);
let session = null;
let busy = false;
let previewUrls = [];
let entries = [];
let viewerGroup = null;
let viewerIndex = 0;
let swipeStart = null;
function setProgress(value) {
  $("upload-progress").hidden = false;
  $("upload-progress").value = value;
}
const recoveredImages = new Map();
const imageRecoveries = new Map();
const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
const localDate = () => new Intl.DateTimeFormat("en-CA", {timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit"}).format(new Date());
const publicPhotoUrl = path => base + "/storage/v1/object/public/" + bucket + "/" + path.split("/").map(encodeURIComponent).join("/");
const pathUrl = path => recoveredImages.get(path) || publicPhotoUrl(path);
const canDelete = entry => session && session.expires_at > Date.now() && entry.owner_id === session.user.id;
const deleteControl = entry => canDelete(entry) ? '<button type="button" class="button button-soft button-small" data-delete-group="' + escapeHtml(entry.id) + '"' + (busy ? ' disabled' : '') + '>删除这一组</button>' : '';
function uploaderMark(entry) {
  const identity = uploaderById[entry.owner_id];
  return identity ? '<span class="uploader-mark ' + (identity.symbol === "♂" ? "uploader-male" : "uploader-female") + '" title="' + identity.label + '" aria-label="' + identity.label + '">' + identity.symbol + '</span>' : "";
};

function updateTimer() {
  const seconds = Math.max(0, Math.floor((Date.now() - Date.parse("2026-10-21T00:00:00+08:00")) / 1000));
  $("day-count").textContent = Math.floor(seconds / 86400);
  $("hour-count").textContent = String(Math.floor(seconds % 86400 / 3600)).padStart(2, "0");
  $("minute-count").textContent = String(Math.floor(seconds % 3600 / 60)).padStart(2, "0");
  $("second-count").textContent = String(seconds % 60).padStart(2, "0");
  const parts = localDate().split("-").map(Number);
  $("acquaintance-months").textContent = Math.max(0, (parts[0] - 2024) * 12 + parts[1] - 10);
}

async function api(path, options = {}, authenticated = false) {
  if (authenticated && (!session || session.expires_at <= Date.now())) throw new Error("登录已过期，请退出后重新登录；已填写的内容会保留。");
  const headers = {apikey: config.key, ...options.headers};
  if (authenticated) headers.Authorization = "Bearer " + session.access_token;
  const response = await fetch(base + path, {...options, headers});
  const text = await response.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (!response.ok) throw new Error(data?.msg || data?.message || data?.error_description || "请求失败（" + response.status + "）");
  return data;
}

function validateGroup(files, caption) {
  if (!caption.trim()) throw new Error("请为这一组照片填写配文，不能只输入空格。");
  if (caption.trim().length > 3000) throw new Error("配文最多 3000 字。");
  if (!files.length || files.length > 9) throw new Error("每组请选择 1–9 张照片。");
  for (const file of files) {
    if (!["image/jpeg", "image/png", "image/webp", "image/gif"].includes(file.type)) throw new Error("请选择 JPG、PNG、WebP 或 GIF 照片。");
    if (!file.size || file.size > 15 * 1024 * 1024) throw new Error(file.name + " 为空或超过 15 MB。");
  }
}

async function preparePhoto(file) {
  // 保留 GIF 动画；其余支持的格式压成最长边 1600px、质量 0.82 的 JPEG。
  if (file.type === "image/gif") return {blob: file, type: file.type, extension: "gif", name: file.name};
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d", {alpha: false});
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error(file.name + " 压缩失败，请尝试转换图片格式。")), "image/jpeg", 0.82));
    return {blob, type: "image/jpeg", extension: "jpg", name: file.name.replace(/\.[^.]+$/, "") + ".jpg"};
  } finally { bitmap.close(); }
}

function render() {
  $("memory-count").textContent = entries.length;
  $("timeline").innerHTML = entries.length ? entries.map(e => '<article class="memory"><p class="memory-date">' + escapeHtml(e.date) + ' ' + uploaderMark(e) + '</p><p class="memory-content">' + escapeHtml(e.caption) + '</p><p class="field-hint">' + e.paths.length + ' 张照片</p></article>').join("") : '<div class="empty-state"><strong>第一条回忆，等你们来写</strong></div>';
  $("gallery-grid").innerHTML = entries.length ? entries.map((e, group) => '<article class="photo-group"><p class="photo-entry-date">' + escapeHtml(e.date) + ' · ' + e.paths.length + ' 张 ' + uploaderMark(e) + '</p><div class="group-photos">' + e.paths.map((path, index) => '<button type="button" class="gallery-photo" data-group="' + group + '" data-index="' + index + '" aria-label="查看第 ' + (index + 1) + ' 张照片"><img data-photo-path="' + escapeHtml(path) + '" src="' + escapeHtml(pathUrl(path)) + '" alt="' + escapeHtml(e.caption) + '" loading="lazy" referrerpolicy="no-referrer"><span class="photo-error" hidden>照片加载失败，点击重试</span></button>').join("") + '</div><p class="photo-entry-note">' + escapeHtml(e.caption) + '</p>' + deleteControl(e) + '</article>').join("") : '<div class="empty-state"><strong>照片会在这里相遇</strong><p>登录后，留下第一组照片和故事吧。</p></div>';
}

async function loadJournal() {
  try {
    const identities = await api("/rest/v1/rpc/journal_uploaders", {method: "POST", headers: {"Content-Type": "application/json"}, body: "{}"});
    if (Array.isArray(identities)) identities.forEach(identity => {
      if (identity.symbol === "♂" || identity.symbol === "♀") uploaderById[identity.user_id] = {symbol: identity.symbol, label: identity.symbol === "♂" ? "男方" : "女方"};
    });
  } catch { /* 未执行账号映射脚本时仍正常展示照片。 */ }
  // 分页读取，避免记录超过服务默认行数后被静默截断。
  const all = [];
  for (let offset = 0; ; offset += 100) {
    const page = await api("/rest/v1/photo_groups?select=id,owner_id,date,caption,paths&order=date.desc,created_at.desc,id.desc&limit=100&offset=" + offset, {cache: "no-store"});
    if (!Array.isArray(page)) throw new Error("相册返回的数据不正确。");
    all.push(...page);
    if (page.length < 100) break;
  }
  entries = all;
  render();
}

function clearPreviews() {
  previewUrls.forEach(URL.revokeObjectURL);
  previewUrls = [];
  $("upload-preview").replaceChildren();
}

$("upload-photos").addEventListener("change", () => {
  clearPreviews();
  const files = Array.from($("upload-photos").files);
  try {
    validateGroup(files, "预览");
    files.forEach(file => {
      const image = document.createElement("img");
      image.src = URL.createObjectURL(file);
      image.alt = file.name;
      previewUrls.push(image.src);
      $("upload-preview").append(image);
    });
    $("upload-message").textContent = "已选择 " + files.length + " 张照片，整组共用下面这一段配文。";
  } catch (error) { $("upload-message").textContent = error.message; }
});

$("login-form").addEventListener("submit", async event => {
  event.preventDefault();
  $("login-button").disabled = true;
  $("login-button").textContent = "正在登录…";
  try {
    const result = await api("/auth/v1/token?grant_type=password", {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({email: $("email").value.trim(), password: $("password").value})});
    session = {...result, expires_at: Date.now() + result.expires_in * 1000};
    const allowed = await api("/rest/v1/upload_members?select=user_id&user_id=eq." + session.user.id, {}, true);
    if (!allowed.length) { session = null; throw new Error("此账号没有上传权限，请联系网站管理者添加。"); }
    $("password").value = "";
    $("login-form").hidden = true;
    $("upload-form").hidden = false;
    $("connection-message").textContent = "已登录，可以上传照片啦。";
    $("upload-message").textContent = "";
    render();
  } catch (error) { session = null; $("upload-message").textContent = "登录失败：" + error.message; }
  finally { $("login-button").disabled = false; $("login-button").textContent = "登录"; }
});

$("logout-button").addEventListener("click", async () => {
  if (busy) return;
  try { await api("/auth/v1/logout", {method: "POST"}, true); } catch { /* 本地仍可退出 */ }
  session = null;
  $("upload-form").hidden = true;
  $("login-form").hidden = false;
  $("connection-message").textContent = "登录后即可上传。";
  render();
});

$("upload-form").addEventListener("submit", async event => {
  event.preventDefault();
  if (busy) return;
  const files = Array.from($("upload-photos").files);
  const caption = $("upload-caption").value.trim();
  try { validateGroup(files, caption); } catch (error) { $("upload-message").textContent = error.message; return; }
  if (!session) { $("upload-message").textContent = "请先登录。"; return; }
  busy = true;
  $("upload-fields").disabled = true;
  const id = crypto.randomUUID();
  setProgress(0);
  const uploaded = [];
  let commitStarted = false;
  let saved = false;
  try {
    const preparedFiles = [];
    let originalSize = 0;
    let preparedSize = 0;
    for (let i = 0; i < files.length; i++) {
      $("upload-message").textContent = "正在压缩第 " + (i + 1) + " / " + files.length + " 张照片…";
      const prepared = await preparePhoto(files[i]);
      preparedFiles.push(prepared);
      originalSize += files[i].size;
      preparedSize += prepared.blob.size;
      setProgress(Math.round((i + 1) / files.length * 30));
    }
    const savedPercent = originalSize ? Math.max(0, Math.round((1 - preparedSize / originalSize) * 100)) : 0;
    $("upload-message").textContent = "照片已优化" + (savedPercent ? "，体积约减少 " + savedPercent + "%" : "") + "，正在上传…";
    for (let i = 0; i < preparedFiles.length; i++) {
      $("upload-message").textContent = "照片已优化，正在上传第 " + (i + 1) + " / " + preparedFiles.length + " 张…";
      const file = preparedFiles[i];
      const extension = file.extension;
      const path = session.user.id + "/" + id + "/" + i + "." + extension;
      // 先记录路径，以便服务已收到文件但网络中断时仍能清理。
      uploaded.push(path);
      await api("/storage/v1/object/" + bucket + "/" + path, {method: "POST", headers: {"Content-Type": file.type}, body: file.blob}, true);
      setProgress(30 + Math.round((i + 1) / preparedFiles.length * 60));
    }
    $("upload-message").textContent = "照片已传完，正在保存配文…";
    commitStarted = true;
    try {
      await api("/rest/v1/photo_groups", {method: "POST", headers: {"Content-Type": "application/json", Prefer: "return=minimal"}, body: JSON.stringify({id, owner_id: session.user.id, date: $("upload-date").value, caption, paths: uploaded})}, true);
      saved = true;
    } catch (error) {
      // 避免响应丢失后误删已成功发布的照片。
      const existing = await api("/rest/v1/photo_groups?select=id&id=eq." + id, {cache: "no-store"});
      if (existing.length) saved = true;
      else { commitStarted = false; throw error; }
    }
    $("upload-form").reset();
    setProgress(100);
    $("upload-date").value = localDate();
    clearPreviews();
    $("upload-message").textContent = "这一组照片和配文已上传成功。";
    try { await loadJournal(); } catch { $("upload-message").textContent += " 列表暂时刷新失败，请稍后刷新页面。"; }
  } catch (error) {
    let cleanupFailed = false;
    $("upload-progress").hidden = true;
    if (!commitStarted && !saved && uploaded.length) {
      try { await api("/storage/v1/object/" + bucket, {method: "DELETE", headers: {"Content-Type": "application/json"}, body: JSON.stringify({prefixes: uploaded})}, true); }
      catch { cleanupFailed = true; }
    }
    $("upload-message").textContent = (commitStarted ? "暂时无法确认是否已保存，请刷新查看后再重试。" : "上传失败，照片选择和配文已保留，可以重试。") + "\n" + error.message + (cleanupFailed ? "\n部分文件未清理，请管理者检查存储中的记录 " + id : "");
  } finally { busy = false; $("upload-fields").disabled = false; }
});

async function recoverImage(image) {
  const path = image.dataset.photoPath;
  if (!path) return;
  const hint = image.parentElement.querySelector('.photo-error');
  if (image.dataset.recovering === 'done') {
    if (hint) { hint.hidden = false; hint.textContent = '照片加载失败，点击重试'; }
    return;
  }
  image.dataset.recovering = 'done';
  try {
    if (!imageRecoveries.has(path)) imageRecoveries.set(path, (async () => {
      const response = await fetch(publicPhotoUrl(path), {headers: {apikey: config.key}, cache: 'reload', signal: AbortSignal.timeout(20000)});
      if (!response.ok) throw new Error('HTTP ' + response.status);
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      if (recoveredImages.has(path)) URL.revokeObjectURL(recoveredImages.get(path));
      recoveredImages.set(path, url);
      return url;
    })());
    image.src = await imageRecoveries.get(path);
    if (hint) hint.hidden = true;
  } catch {
    if (hint) { hint.hidden = false; hint.textContent = '照片加载失败，点击重试'; }
  } finally { imageRecoveries.delete(path); }
}
$("gallery-grid").addEventListener("error", event => {
  if (event.target.matches('img[data-photo-path]')) recoverImage(event.target);
}, true);

async function deleteGroup(id) {
  const entry = entries.find(item => item.id === id);
  if (busy || !entry || !canDelete(entry)) return;
  if (!window.confirm('确定删除这组 ' + entry.paths.length + ' 张照片和配文吗？删除后无法恢复。')) return;
  busy = true;
  $("upload-fields").disabled = true;
  render();
  let deleted = false;
  try {
    const rows = await api('/rest/v1/photo_groups?id=eq.' + encodeURIComponent(id), {method: 'DELETE', headers: {Prefer: 'return=representation'}}, true);
    if (!Array.isArray(rows) || rows.length !== 1) throw new Error('未删除任何记录，请确认已执行删除权限 SQL 并登录上传该组照片的账号。');
    deleted = true;
    entries = entries.filter(item => item.id !== id);
    await api('/storage/v1/object/' + bucket, {method: 'DELETE', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({prefixes: rows[0].paths})}, true);
    $("upload-message").textContent = '这一组照片和配文已删除。';
    entry.paths.forEach(path => { if (recoveredImages.has(path)) URL.revokeObjectURL(recoveredImages.get(path)); recoveredImages.delete(path); });
  } catch (error) {
    $("upload-message").textContent = deleted ? '记录已删除，但云端照片清理失败，请在 Supabase Storage 中清理记录文件夹 ' + id + '。' : '删除未完成：' + error.message + ' 如连接中断，请刷新确认结果。';
  } finally { busy = false; $("upload-fields").disabled = false; render(); }
}

$("gallery-grid").addEventListener("click", event => {
  const deleteButton = event.target.closest('[data-delete-group]');
  if (deleteButton) { deleteGroup(deleteButton.dataset.deleteGroup); return; }
  const button = event.target.closest("[data-group]");
  if (!button) return;
  const hint = button.querySelector('.photo-error');
  if (hint && !hint.hidden) {
    const image = button.querySelector('img');
    delete image.dataset.recovering;
    hint.textContent = '正在重新加载…';
    recoverImage(image);
    return;
  }
  viewerGroup = entries[Number(button.dataset.group)];
  viewerIndex = Number(button.dataset.index);
  showViewerPhoto();
  $("photo-viewer").showModal();
});
function showViewerPhoto() {
  if (!viewerGroup) return;
  $("viewer-feedback").textContent = "照片加载中…";
  $("viewer-retry").hidden = true;
  $("viewer-image").alt = viewerGroup.caption;
  $("viewer-image").src = pathUrl(viewerGroup.paths[viewerIndex]);
  $("viewer-caption").textContent = viewerGroup.date + " · " + viewerGroup.caption;
  $("viewer-count").textContent = (viewerIndex + 1) + " / " + viewerGroup.paths.length;
  $("viewer-prev").disabled = viewerIndex === 0;
  $("viewer-next").disabled = viewerIndex === viewerGroup.paths.length - 1;
}
function moveViewer(step) {
  if (!viewerGroup) return;
  const next = viewerIndex + step;
  if (next < 0 || next >= viewerGroup.paths.length) return;
  viewerIndex = next;
  showViewerPhoto();
}
$("viewer-prev").addEventListener("click", () => moveViewer(-1));
$("viewer-next").addEventListener("click", () => moveViewer(1));
$("viewer-image").addEventListener("load", () => { $("viewer-feedback").textContent = viewerGroup?.paths.length > 1 ? "左右滑动可切换照片" : ""; });
$("viewer-image").addEventListener("error", () => { if (viewerGroup) { $("viewer-feedback").textContent = "照片暂时无法加载，请重试。"; $("viewer-retry").hidden = false; } });
$("viewer-retry").addEventListener("click", () => { if (viewerGroup) { showViewerPhoto(); $("viewer-image").src = publicPhotoUrl(viewerGroup.paths[viewerIndex]) + '?retry=' + Date.now(); } });
$("photo-viewer").addEventListener("keydown", event => {
  if (event.key === "ArrowLeft" || event.key === "ArrowRight") { event.preventDefault(); moveViewer(event.key === "ArrowLeft" ? -1 : 1); }
});
$("viewer-image").addEventListener("touchstart", event => { swipeStart = event.touches.length === 1 ? {x: event.touches[0].clientX, y: event.touches[0].clientY} : null; }, {passive: true});
$("viewer-image").addEventListener("touchcancel", () => { swipeStart = null; });
$("viewer-image").addEventListener("touchend", event => {
  if (!swipeStart || event.touches.length) return;
  const dx = event.changedTouches[0].clientX - swipeStart.x;
  const dy = event.changedTouches[0].clientY - swipeStart.y;
  swipeStart = null;
  if (Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy) * 1.5) moveViewer(dx < 0 ? 1 : -1);
}, {passive: true});
$("close-viewer").addEventListener("click", () => $("photo-viewer").close());
$("photo-viewer").addEventListener("click", event => { if (event.target === event.currentTarget) event.currentTarget.close(); });
$("photo-viewer").addEventListener("close", () => { viewerGroup = null; swipeStart = null; $("viewer-image").removeAttribute("src"); });
window.addEventListener("beforeunload", event => { if (busy) { event.preventDefault(); event.returnValue = ""; } });
updateTimer();
setInterval(updateTimer, 1000);
$("upload-date").value = localDate();
render();
if (!/^https:\/\//.test(base) || !config.key) {
  $("connection-message").textContent = "在线相册尚未开通，配置完成后即可登录上传。";
} else {
  $("login-form").hidden = false;
  $("connection-message").textContent = "登录后即可上传一组照片和配文。";
  loadJournal().catch(error => { $("upload-message").textContent = "相册加载失败，请刷新重试：" + error.message; });
}
