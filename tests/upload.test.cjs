const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const code = fs.readFileSync('app.js', 'utf8');
function setup() {
  const nodes = new Map();
  const node = id => {
    if (!nodes.has(id)) nodes.set(id, {value: '', files: [], handlers: {}, addEventListener(type, fn) {this.handlers[type] = fn;}, replaceChildren() {}, append() {}, reset() {this.resetCalled = true;}});
    return nodes.get(id);
  };
  const context = vm.createContext({document: {getElementById: node}, window: {LOVE_CONFIG: {}, addEventListener() {}}, URL, Intl, Date, setInterval() {}, crypto: {randomUUID: () => 'group-id'}, console});
  vm.runInContext(code, context);
  return {context, node};
}
const photo = {type: 'image/jpeg', size: 100, name: 'test.jpg'};
test('required group caption and supported file limits', () => {
  const {context} = setup();
  for (const caption of ['', '   ', '\n\t', '\u3000', '\u00a0']) assert.throws(() => context.validateGroup([photo], caption));
  assert.throws(() => context.validateGroup([], 'caption'));
  assert.throws(() => context.validateGroup(Array(10).fill(photo), 'caption'));
  assert.throws(() => context.validateGroup([{...photo, size: 16 * 1024 * 1024}], 'caption'));
  assert.throws(() => context.validateGroup([{...photo, type: 'text/html'}], 'caption'));
  context.validateGroup([photo], 'caption');
  context.validateGroup(Array(9).fill(photo), 'caption');
});
async function upload(failSecond) {
  const env = setup();
  env.node('upload-photos').files = [photo, photo];
  env.node('upload-caption').value = '  shared caption  ';
  env.node('upload-date').value = '2026-12-03';
  vm.runInContext('session = {user:{id:"user"},access_token:"test",expires_at:Date.now()+60000}', env.context);
  const calls = [];
  env.context.preparePhoto = async file => ({blob: file, type: 'image/jpeg', extension: 'jpg'});
  env.context.api = async (path, options) => {
    calls.push({path, options});
    if (failSecond && path.endsWith('/1.jpg')) throw new Error('offline');
    if (path.startsWith('/rest/v1/photo_groups?')) return [];
    return null;
  };
  await env.node('upload-form').handlers.submit({preventDefault() {}});
  return {...env, calls};
}
test('two photos commit once with one trimmed caption after both uploads', async () => {
  const {calls, node} = await upload(false);
  const insert = calls.find(c => c.path === '/rest/v1/photo_groups');
  const record = JSON.parse(insert.options.body);
  assert.equal(record.caption, 'shared caption');
  assert.equal(record.paths.length, 2);
  assert.equal(calls.indexOf(insert), 2);
  assert.equal(node('upload-form').resetCalled, true);
  assert.equal(node('upload-fields').disabled, false);
  assert.equal(node('upload-progress').value, 100);
});
test('partial upload failure cleans pending objects and preserves form', async () => {
  const {calls, node} = await upload(true);
  assert.equal(calls.some(c => c.path === '/rest/v1/photo_groups'), false);
  assert.equal(calls.at(-1).options.method, 'DELETE');
  assert.equal(node('upload-form').resetCalled, undefined);
  assert.equal(node('upload-caption').value, '  shared caption  ');
  assert.equal(node('upload-progress').hidden, true);
  assert.equal(node('upload-fields').disabled, false);
});
test('all literal DOM references exist and no duplicate ids', () => {
  const html = fs.readFileSync('index.html', 'utf8');
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]);
  assert.equal(new Set(ids).size, ids.length);
  for (const match of code.matchAll(/\$\("([^"]+)"\)/g)) assert.ok(ids.includes(match[1]), match[1]);
  assert.ok(!html.includes('????'));
});
test('compression scales photos before encoding JPEG and preserves GIF', async () => {
  const {context} = setup();
  const jpeg = {size: 50};
  let closed = false;
  context.createImageBitmap = async () => ({width: 4000, height: 3000, close() {closed = true;}});
  context.document.createElement = () => ({getContext: () => ({fillRect() {}, drawImage() {}}), toBlob(callback, type, quality) {
    assert.equal(this.width, 1600);
    assert.equal(this.height, 1200);
    assert.equal(type, 'image/jpeg');
    assert.equal(quality, 0.82);
    callback(jpeg);
  }});
  assert.equal((await context.preparePhoto(photo)).blob, jpeg);
  assert.ok(closed);
  const gif = {...photo, type: 'image/gif'};
  assert.equal((await context.preparePhoto(gif)).blob, gif);
});
test('only an owner can delete a group and storage is cleaned after row deletion', async () => {
  const {context, node} = setup();
  const group = {id: 'group-id', owner_id: 'user', paths: ['user/group-id/0.jpg']};
  context.testGroup = group;
  context.window.confirm = () => true;
  vm.runInContext('entries = [testGroup]; session = {user:{id:"other"},expires_at:Date.now()+60000}', context);
  const calls = [];
  context.api = async (path, options) => { calls.push([path, options]); return [group]; };
  await context.deleteGroup(group.id);
  assert.equal(calls.length, 0);
  vm.runInContext('session.user.id = "user"', context);
  await context.deleteGroup(group.id);
  assert.equal(calls[0][0], '/rest/v1/photo_groups?id=eq.group-id');
  assert.equal(calls[1][0], '/storage/v1/object/love-photos');
  assert.deepEqual(JSON.parse(calls[1][1].body).prefixes, group.paths);
  assert.equal(node('memory-count').textContent, 0);
});
test('viewer navigation respects group bounds and vertical gestures do not switch photos', () => {
  const {context, node} = setup();
  vm.runInContext('viewerGroup = {paths:["a.jpg","b.jpg"],caption:"story",date:"2026-12-04"}; viewerIndex = 0;', context);
  context.showViewerPhoto();
  assert.equal(node('viewer-prev').disabled, true);
  context.moveViewer(-1);
  assert.equal(node('viewer-count').textContent, '1 / 2');
  context.moveViewer(1);
  assert.equal(node('viewer-count').textContent, '2 / 2');
  assert.equal(node('viewer-next').disabled, true);
  context.moveViewer(1);
  assert.equal(node('viewer-count').textContent, '2 / 2');
  node('viewer-image').handlers.touchstart({touches:[{clientX:0,clientY:0}]});
  node('viewer-image').handlers.touchend({touches:[],changedTouches:[{clientX:80,clientY:200}]});
  assert.equal(node('viewer-count').textContent, '2 / 2');
  node('viewer-image').handlers.touchstart({touches:[{clientX:0,clientY:0}]});
  node('viewer-image').handlers.touchend({touches:[],changedTouches:[{clientX:100,clientY:5}]});
  assert.equal(node('viewer-count').textContent, '1 / 2');
});
test('known upload account IDs map to gender symbols without showing emails', () => {
  const {context} = setup();
  vm.runInContext('uploaderById["c5d5dfde-5ab1-457d-923e-cf709f21c5f0"] = {symbol:"♂",label:"男方"}; uploaderById["b3512ea3-ccb8-4c3c-aa8c-133d35a598d8"] = {symbol:"♀",label:"女方"};', context);
  assert.match(context.uploaderMark({owner_id:'c5d5dfde-5ab1-457d-923e-cf709f21c5f0'}), /♂/);
  assert.match(context.uploaderMark({owner_id:'b3512ea3-ccb8-4c3c-aa8c-133d35a598d8'}), /♀/);
  assert.equal(context.uploaderMark({owner_id:'other'}), '');
  assert.doesNotMatch(context.uploaderMark({owner_id:'c5d5dfde-5ab1-457d-923e-cf709f21c5f0'}), /@163\.com/);
});
