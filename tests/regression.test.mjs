import test from "node:test";
import assert from "node:assert/strict";

// Standalone checks for the maintenance fixes; no Foundry server or world is modified.
const hooks = new Map();
globalThis.Hooks = { on: (name, fn) => hooks.set(name, fn), once: (name, fn) => hooks.set(name, fn) };
globalThis.foundry = { applications: { api: { ApplicationV2: class {}, HandlebarsApplicationMixin: base => base }, ux: {} } };
const { MonksLittleDetails: M, patchFunc } = await import("../monks-little-details.js");
const { HUDChanges } = await import("../js/hud-changes.js");
const { UpdateImages } = await import("../apps/update-images.js");
const { ModuleWarning } = await import("../apps/module-warning.js");
const { MMCQ } = await import("../quantize.js");
M._rejectlist = {};
M._onlylist = {};

test("v14 dictionary status registration preserves core IDs and refreshes/removes custom statuses", () => {
    const core = { id: "charmed", name: "Charmed", changes: [{ key: "core" }] };
    globalThis.CONFIG = { statusEffects: { charmed: core } };
    let enabled = true;
    globalThis.game = { system: { id: "dnd5e" }, settings: { get: (_, key) => key === "add-extra-statuses" ? enabled : [] } };
    M._addedStatuses.clear();
    M.syncAdditionalEffects([{ id: "charmed", name: "Not core" }, { id: "crippled", name: "Crippled" }, { id: "__proto__", name: "Invalid" }, { id: "crippled", name: "Duplicate" }]);
    assert.equal(CONFIG.statusEffects.charmed, core);
    assert.equal(CONFIG.statusEffects.crippled.name, "Crippled");
    assert.equal(Object.keys(CONFIG.statusEffects).length, 2);
    M.syncAdditionalEffects([{ id: "crippled", name: "Updated" }, { id: "rage-alt", name: "Rage" }]);
    assert.equal(CONFIG.statusEffects.crippled.name, "Updated");
    const external = { id: "rage-alt", name: "External module" };
    CONFIG.statusEffects["rage-alt"] = external;
    M.syncAdditionalEffects([]);
    assert.equal(CONFIG.statusEffects.crippled, undefined);
    assert.equal(CONFIG.statusEffects["rage-alt"], external);
    M.syncAdditionalEffects([{ id: "custom", name: "Example" }]);
    enabled = false; M.syncAdditionalEffects();
    assert.equal(CONFIG.statusEffects.custom, undefined);
});

test("wrapper calls original with correct context; lib-wrapper rejection is not bypassed", () => {
    const target = { value: 5, method(n) { return this.value + n; }, other() { return 7; } };
    globalThis.mldTestTarget = target;
    globalThis.game = { modules: new Map() };
    assert.equal(patchFunc("mldTestTarget.method", function (wrapped, n) { return wrapped(n) * 2; }), true);
    assert.equal(target.method(3), 16);
    assert.equal(patchFunc("mldTestTarget.absent", () => 1), false);
    game.modules.set("lib-wrapper", { active: true });
    globalThis.libWrapper = { register() { throw new Error("simulated conflict"); } };
    assert.equal(patchFunc("mldTestTarget.other", () => 0), false);
    assert.equal(target.other(), 7);
});

test("bulk image update restores compendium lock after a rejected load", async () => {
    const pack = { locked: true, title: "Test", configure: async function({ locked }) { this.locked = locked; }, getDocuments: async () => { throw new Error("load rejected"); } };
    await assert.rejects(UpdateImages.prototype.fixImages.call({ addText() {} }, pack, [], [], "", {}), /load rejected/);
    assert.equal(pack.locked, true);
});

test("bulk image update skips missing sound folder and leaves initially unlocked compendium unlocked", async () => {
    globalThis.foundry.utils = { duplicate: structuredClone, isEmpty: object => Object.keys(object).length === 0 };
    const pack = { locked: false, title: "Test", configure: async () => assert.fail("should not change lock"), getDocuments: async () => [{ name: "Demo", system: {} }] };
    await UpdateImages.prototype.fixImages.call({ addText() {}, fixEntry: () => assert.fail("no folders selected") }, pack, [], [], "", { strict: true });
    assert.equal(pack.locked, false);
});

test("conversion remembers each token folder under its own flag", async () => {
    const flags = new Map();
    const pack = { documentName: "Actor" };
    globalThis.game = { packs: new Map([["demo", pack]]), user: { setFlag: async (_, name, value) => flags.set(name, value) } };
    globalThis.$ = () => ({ empty() {}, 0: {} });
    foundry.applications.ux.FormDataExtended = class { object = { compendium: "demo", "token-folder.1": "a", "token-folder.2": "b", "token-folder.3": "c" }; };
    const app = { changeTab() {}, async fixImages(p, avatars, tokens) { assert.equal(p, pack); assert.deepEqual(tokens, ["a", "b", "c"]); } };
    await UpdateImages.convert.call(app);
    assert.deepEqual([flags.get("token1"), flags.get("token2"), flags.get("token3")], ["a", "b", "c"]);
    assert.equal(flags.has("token{i}"), false);
    assert.equal(app._converting, false);
});

test("Clear All removes standalone conditions but keeps DAE/spell or multi-status effects", async () => {
    globalThis.game = { system: { id: "dnd5e" } };
    globalThis.CONFIG = { statusEffects: { prone: {}, rage: {}, restrained: {}, slowed: {} } };
    const removed = [], warnings = [];
    globalThis.ui = { notifications: { warn: m => warnings.push(m) } };
    const effects = [
        { statuses: new Set(["prone"]), changes: [] },
        { statuses: new Set(["rage"]), origin: "Actor.a.Item.s" },
        { statuses: new Set(["restrained", "slowed"]) }
    ];
    const actor = { isOwner: true, uuid: "Actor.a", effects, toggleStatusEffect: async (id, opts) => { assert.equal(opts.active, false); removed.push(id); } };
    const app = { object: { actor }, _getStatusEffectChoices: () => Object.fromEntries(["prone", "rage", "restrained", "slowed"].map(id => [id, { id, isActive: true }])) };
    await HUDChanges.clearAll.call(app, { preventDefault() {}, stopPropagation() {} });
    assert.deepEqual(removed, ["prone"]);
    assert.equal(warnings.length, 1);
    assert.equal(app._mldClearing, false);
});

test("M-key move clamps to actual scene bounds and recovers after failure", async () => {
    globalThis.CONST = { GRID_TYPES: { GRIDLESS: 0 } };
    globalThis.game = { user: { isGM: true }, keybindings: { bindings: new Map([["monks-little-details.movement-key", [{ key: "KeyM" }]]]) }, keyboard: { downKeys: new Set(["KeyM"]) } };
    let moved;
    const scene = { id: "scene1", grid: { type: 1 }, dimensions: { size: 100, sceneRect: { x: 200, y: 200, width: 1000, height: 1000 } }, async updateEmbeddedDocuments(type, updates, operation) { moved = operation.movement.a.waypoints; throw new Error("simulated rejection"); } };
    const token = { id: "a", parent: scene, x: 300, y: 300, width: 1, height: 1 };
    globalThis.canvas = { ready: true, scene, app: { stage: {} }, tokens: { controlled: [{ document: token }] } };
    M.movingToken = false;
    await M.moveTokens({ getLocalPosition: () => ({ x: 5000, y: 0 }) });
    assert.deepEqual(moved, [{ x: 1100, y: 200 }]);
    assert.equal(M.movingToken, false);
});

test("feature warning uses available DialogV2 and socket dispatcher is not exposed", async () => {
    foundry.applications.api.DialogV2 = { prompt: options => options };
    const dialog = ModuleWarning.show();
    assert.match(dialog.content, /Monk's Combat Details/);
    assert.equal(M.onMessage, undefined);
});

test("palette handles a monochrome image without generating empty boxes", () => {
    const palette = MMCQ.quantize(Array(100).fill([18, 40, 90]), 5).palette();
    assert.equal(palette.length, 1);
    assert.ok(palette[0].every(Number.isFinite));
    const many = Array.from({ length: 96 }, (_, i) => [(i * 13) % 256, (i * 29) % 256, (i * 7) % 256]);
    assert.ok(MMCQ.quantize(many, 5).palette().every(c => c.every(Number.isFinite)));
});

test("list-based status registration supports add, edit and removal while preserving foreign entries", () => {
    const core = { id: "prone", name: "Prone" };
    const registry = [core];
    globalThis.CONFIG = { statusEffects: registry };
    globalThis.game = { system: { id: "dnd5e" }, settings: { get: () => true } };
    M._addedStatuses.clear();
    M.syncAdditionalEffects([{id:"prone", name:"Wrong"}, {id:"crippled", name:"Crippled"}]);
    assert.equal(M.statusConfig("prone"), core);
    assert.equal(M.statusConfig("crippled").name, "Crippled");
    M.syncAdditionalEffects([{id:"crippled",name:"Crippled II"}]);
    assert.equal(registry.length, 2);
    assert.equal(M.statusConfig("crippled").name, "Crippled II");
    M.syncAdditionalEffects([]);
    assert.deepEqual(registry, [core]);
    M.syncAdditionalEffects([{id:"crippled",name:"Crippled"}]);
    const replacement = {id:"crippled",name:"Defined by system"};
    registry[1] = replacement;
    M.syncAdditionalEffects([]);
    assert.equal(M.statusConfig("crippled"), replacement);
    assert.equal(CONFIG.statusEffects, registry);
});

test("HUD Clear All resolves list entries and leaves extra effect changes in place", async () => {
    globalThis.CONFIG = {statusEffects:[{id:"prone"}, {id:"protected"}]};
    globalThis.game = {system:{id:"dnd5e"}};
    const removed = [], warnings = [];
    globalThis.ui = { notifications: {warn:text=>warnings.push(text)} };
    const actor = {
        isOwner: true, uuid:"Actor.test",
        effects:[{statuses:new Set(["prone"])}, {statuses:new Set(["protected"]), changes:[{key:"system.abilities.str.value",value:20}]}],
        toggleStatusEffect: async (id, opts) => removed.push([id,opts.active])
    };
    const self = { object:{actor}, _getStatusEffectChoices:()=>CONFIG.statusEffects.map(status=>({...status,isActive:true})) };
    await HUDChanges.clearAll.call(self,{preventDefault(){},stopPropagation(){}});
    assert.deepEqual(removed, [["prone",false]]);
    assert.equal(warnings.length,1);
});

test("chat timestamps tolerate absent and third-party rendering contexts", () => {
    const render = hooks.get("renderChatMessageHTML");
    const timestamp = 1723456789000, element = {}, html = { querySelectorAll: () => [element] };
    render({timestamp}, html, {});
    assert.equal(element.title,new Date(timestamp).toLocaleString());
    element.title = "";
    render({timestamp},html);
    assert.equal(element.title,new Date(timestamp).toLocaleString());
    element.title = "";
    render({},html,{message:{timestamp}});
    assert.equal(element.title,new Date(timestamp).toLocaleString());
    element.title = "";
    render({},html,{});
    render({timestamp:"not a timestamp"},html);
    assert.equal(element.title,"");
});

test("palette lookup can map RGB colors inside a quantized box", () => {
    const color = [58, 88, 124];
    const quantized = MMCQ.quantize([color], 5);
    assert.deepEqual(quantized.map(color), quantized.palette()[0]);
});

test("bulk writes target only the selected compendium and restore its lock after a rejected save", async () => {
    const events = [];
    const pack = {
        title:"Example", collection:"world.demo", documentName:"Actor", locked:true,
        configure: async ({locked}) => { pack.locked=locked; events.push(locked ? "locked" : "unlocked"); },
        getDocuments: async () => [{_id:"a", name:"Wolf", system:{}}]
    };
    globalThis.game = { packs:new Map([[pack.collection,pack]]) };
    foundry.utils = { duplicate:structuredClone, mergeObject:Object.assign, isEmpty:obj=>!Object.keys(obj).length };
    globalThis.CONFIG = { Actor:{documentClass:{updateDocuments: async (updates,options) => {
        events.push(["save",options.pack,updates,pack.locked]);
        throw new Error("save rejected");
    }}}};
    const app = {addText(){}, async fixEntry() { events.push(["scan",pack.locked]); return {img:"Wolf.webp"}; }};
    await assert.rejects(UpdateImages.prototype.fixImages.call(app, pack, ["Portraits"], [], "", {strict:true}),/save rejected/);
    assert.deepEqual(events,[["scan",true],"unlocked",["save","world.demo",[{img:"Wolf.webp",_id:"a"}],false],"locked"]);
    assert.equal(pack.locked,true);
});

test("an unavailable pack cancels a bulk write without unlocking anything", async () => {
    const pack = { title:"Missing", collection:"world.missing", documentName:"Actor", locked:true,
        configure: async () => assert.fail("lock must not change"),
        getDocuments: async () => [{_id:"a",name:"Wolf",system:{}}] };
    globalThis.game = {packs:new Map()};
    foundry.utils = {mergeObject:Object.assign,isEmpty:obj=>!Object.keys(obj).length};
    const app = {addText(){}, async fixEntry(){ return {img:"Wolf.webp"}; }};
    await assert.rejects(UpdateImages.prototype.fixImages.call(app,pack,["Portraits"],[],"",{strict:true}), /no longer available/);
});

test("custom effects retain metadata when editing and deleting a row", async () => {
    const { EditEffects } = await import("../apps/edit-effects.js");
    const values = { effects:{ 0:{id:"test.custom",name:"Renamed"}, 1:{id:"other",name:"Other"} } };
    foundry.utils = {expandObject:data=>data};
    foundry.applications.ux.FormDataExtended = class {object=values};
    const app = {effects:[{id:"test.custom",name:"Before",img:"icon.svg",order:3},{id:"other",name:"Other"}],
        _update:EditEffects.prototype._update,render(){}};
    EditEffects.removeEffect.call(app,{target:{closest:()=>({dataset:{effectId:"other"}})}});
    assert.deepEqual(app.effects,[{id:"test.custom",name:"Renamed",img:"icon.svg",order:3}]);
});
