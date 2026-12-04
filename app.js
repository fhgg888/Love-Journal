"use strict";
const $ = id => document.getElementById(id);
const config = window.LOVE_CONFIG || {};
const base = (config.url || "").replace(/\/$/, "");
const bucket = "love-photos";
let session = null;
let busy = false;
let previewUrls = [];
let entries = [];
const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
const localDate = () => new Intl.DateTimeFormat("en-CA", {timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit"}).format(new Date());
const pathUrl = path => base + "/storage/v1/object/public/" + bucket + "/" + path.split("/").map(encodeURIComponent).join("/");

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
  if (!files.length || files.length > 30) throw new Error("每组请选择 1–30 张照片。");
  for (const file of files) {
    if (!["image/jpeg", "image/png", "image/webp", "image/gif"].includes(file.type)) throw new Error("请选择 JPG、PNG、WebP 或 GIF 照片。");
    if (!file.size || file.size > 15 * 1024 * 1024) throw new Error(file.name + " 为空或超过 15 MB。");
  }
}

function render() {
  $("memory-count").textContent = entries.length;
  $("timeline").innerHTML = entries.length ? entries.map(e => '<article class="memory"><p class="memory-date">' + escapeHtml(e.date) + '</p><p class="memory-content">' + escapeHtml(e.caption) + '</p><p class="field-hint">' + e.paths.length + ' 张照片</p></article>').join("") : '<div class="empty-state"><strong>第一条回忆，等你们来写</strong></div>';
  $("gallery-grid").innerHTML = entries.length ? entries.map((e, group) => '<article class="photo-group"><p class="photo-entry-date">' + escapeHtml(e.date) + ' · ' + e.paths.length + ' 张</p><div class="group-photos">' + e.paths.map((path, index) => '<button type="button" class="gallery-photo" data-group="' + group + '" data-index="' + index + '" aria-label="查看第 ' + (index + 1) + ' 张照片"><img src="' + escapeHtml(pathUrl(path)) + '" alt="' + escapeHtml(e.caption) + '" loading="lazy"></button>').join("") + '</div><p class="photo-entry-note">' + escapeHtml(e.caption) + '</p></article>').join("") : '<div class="empty-state"><strong>照片会在这里相遇</strong><p>登录后，留下第一组照片和故事吧。</p></div>';
}

async function loadJournal() {
  // 分页读取，避免记录超过服务默认行数后被静默截断。
  const all = [];
  for (let offset = 0; ; offset += 100) {
    const page = await api("/rest/v1/photo_groups?select=id,date,caption,paths&order=date.desc,created_at.desc,id.desc&limit=100&offset=" + offset, {cache: "no-store"});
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
  } catch (error) { session = null; $("upload-message").textContent = "登录失败：" + error.message; }
  finally { $("login-button").disabled = false; }
});

$("logout-button").addEventListener("click", async () => {
  if (busy) return;
  try { await api("/auth/v1/logout", {method: "POST"}, true); } catch { /* 本地仍可退出 */ }
  session = null;
  $("upload-form").hidden = true;
  $("login-form").hidden = false;
  $("connection-message").textContent = "登录后即可上传。";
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
  const uploaded = [];
  let commitStarted = false;
  let saved = false;
  try {
    for (let i = 0; i < files.length; i++) {
      $("upload-message").textContent = "正在上传第 " + (i + 1) + " / " + files.length + " 张，请保持页面打开…";
      const file = files[i];
      const extension = {"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif"}[file.type];
      const path = session.user.id + "/" + id + "/" + i + "." + extension;
      // 先记录路径，以便服务已收到文件但网络中断时仍能清理。
      uploaded.push(path);
      await api("/storage/v1/object/" + bucket + "/" + path, {method: "POST", headers: {"Content-Type": file.type}, body: file}, true);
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
    $("upload-date").value = localDate();
    clearPreviews();
    $("upload-message").textContent = "这一组照片和配文已上传成功。";
    try { await loadJournal(); } catch { $("upload-message").textContent += " 列表暂时刷新失败，请稍后刷新页面。"; }
  } catch (error) {
    let cleanupFailed = false;
    if (!commitStarted && !saved && uploaded.length) {
      try { await api("/storage/v1/object/" + bucket, {method: "DELETE", headers: {"Content-Type": "application/json"}, body: JSON.stringify({prefixes: uploaded})}, true); }
      catch { cleanupFailed = true; }
    }
    $("upload-message").textContent = (commitStarted ? "暂时无法确认是否已保存，请刷新查看后再重试。" : "上传失败，照片选择和配文已保留，可以重试。") + "\n" + error.message + (cleanupFailed ? "\n部分文件未清理，请管理者检查存储中的记录 " + id : "");
  } finally { busy = false; $("upload-fields").disabled = false; }
});

$("gallery-grid").addEventListener("click", event => {
  const button = event.target.closest("[data-group]");
  if (!button) return;
  const group = entries[Number(button.dataset.group)];
  $("viewer-image").src = pathUrl(group.paths[Number(button.dataset.index)]);
  $("viewer-image").alt = group.caption;
  $("viewer-caption").textContent = group.date + " · " + group.caption;
  $("photo-viewer").showModal();
});
$("close-viewer").addEventListener("click", () => $("photo-viewer").close());
$("photo-viewer").addEventListener("click", event => { if (event.target === event.currentTarget) event.currentTarget.close(); });
$("photo-viewer").addEventListener("close", () => $("viewer-image").removeAttribute("src"));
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
