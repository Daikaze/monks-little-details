import test from "node:test";
import assert from "node:assert/strict";

class TokenHUD {
    _getStatusEffectChoices() { return this.choices; }
}
globalThis.Hooks = { on() {}, once() {} };
globalThis.foundry = { applications: { hud: { TokenHUD }, api: {
    ApplicationV2: class {}, HandlebarsApplicationMixin: base => base
} } };
const { MonksLittleDetails: M } = await import("../monks-little-details.js");
const { HUDChanges: HUD } = await import("../js/hud-changes.js");
const { UpdateImages } = await import("../apps/update-images.js");
M._rejectlist = {};
M._onlylist = {};
const settings = { "alter-hud": true, "basic-conditions": true, "sort-statuses": "columns", "hud-extras": [] };
globalThis.game = { system: { id: "dnd5e" }, modules: new Map(), i18n: { lang: "en", localize: s => s },
    settings: { get: (_, key) => settings[key] } };
HUD.init();
const rows = [{ id: "crippled", name: "Crippled", changes: [
    { key: "system.attributes.movement.walk", type: "multiply", value: "0.5" }
] }, { id: "night-mark", name: "Night Mark" }];
function setup(array = false) {
    game.ready = false;
    M._addedStatuses.clear();
    const prone = { id: "prone", name: "Prone", img: "prone.svg" };
    globalThis.CONFIG = { statusEffects: array ? [prone] : { prone } };
    settings["additional-effects"] = structuredClone(rows);
    settings["add-extra-statuses"] = true;
    M.syncAdditionalEffects();
    const hud = new TokenHUD();
    hud.choices = { prone };
    hud.object = { actor: { isOwner: true, statuses: new Set(["crippled"]), effects: [
        { id: "example", statuses: new Set(["crippled"]), flags: { core: { overlay: true } } }
    ] } };
    return hud;
}

test("a cached HUD recovers missing custom choices and overlay state without mutating its cache", () => {
    const hud = setup();
    const result = hud._getStatusEffectChoices();
    assert.deepEqual(Object.keys(result), ["crippled", "night-mark", "prone"]);
    assert.equal(result.crippled.cssClass, "active overlay");
    assert.equal(result.crippled._id, "example");
    assert.equal(result["night-mark"].isActive, false);
    assert.deepEqual(Object.keys(hud.choices), ["prone"]);
});

test("shared icons remain independent, native state survives and duplicate IDs appear once", () => {
    const hud = setup();
    hud.choices = Object.fromEntries(Object.values(CONFIG.statusEffects).map(row => [row.img, row]));
    const shared = CONFIG.statusEffects.crippled.img;
    hud.choices[shared] = { id: "night-mark", isActive: true, _id: "existing" };
    hud.choices.other = { id: "night-mark" };
    const choices = hud._getStatusEffectChoices();
    assert.equal(Object.keys(choices).length, 3);
    assert.equal(choices.crippled.src, choices[shared].src);
    assert.equal(choices[shared]._id, "existing");
    assert.equal(choices[shared].isActive, true);
});

for (const array of [false, true]) {
    const kind = array ? "array" : "object";
    test("cloned " + kind + " registry can be edited, disabled and enabled again", () => {
        const hud = setup(array);
        CONFIG.statusEffects = structuredClone(CONFIG.statusEffects);
        M.syncAdditionalEffects([{ ...rows[0], name: "Updated" }]);
        assert.equal(hud._getStatusEffectChoices().crippled.title, "Updated");
        assert.equal(M.statusConfig("night-mark"), undefined);
        hud.choices.crippled = { id: "crippled" };
        settings["add-extra-statuses"] = false;
        M.syncAdditionalEffects();
        assert.deepEqual(Object.keys(hud._getStatusEffectChoices()), ["prone"]);
        assert.equal(M.statusConfig("crippled"), undefined);
        settings["add-extra-statuses"] = true;
        M.syncAdditionalEffects();
        assert.equal(Object.values(CONFIG.statusEffects).length, 3);
    });
    test("rebuilt " + kind + " registry recovers changes without replacing third-party statuses", () => {
        const hud = setup(array);
        const foreign = { id: "night-mark", name: "Other module" };
        CONFIG.statusEffects = array ? [foreign] : { "night-mark": foreign };
        const choices = hud._getStatusEffectChoices();
        assert.deepEqual(M.statusConfig("crippled").changes, rows[0].changes);
        assert.equal(choices["night-mark"], undefined);
        M.syncAdditionalEffects([]);
        assert.equal(M.statusConfig("night-mark"), foreign);
        assert.equal(M.statusConfig("crippled"), undefined);
    });
}

test("same-tick refreshes render the open TokenLayer HUD once and skip closed HUDs", async () => {
    const hud = setup();
    let calls = 0;
    hud.rendered = true;
    hud.render = async () => { calls++; };
    game.ready = true;
    globalThis.canvas = { tokens: { hud } };
    await Promise.all([M.refreshStatusHUD(), M.refreshStatusHUD()]);
    assert.equal(calls, 1);
    hud.rendered = false;
    await M.refreshStatusHUD();
    assert.equal(calls, 1);
    hud.rendered = true;
    globalThis.canvas = { hud: { token: hud } };
    await M.refreshStatusHUD();
    assert.equal(calls, 2);
});

test("Clear All recovers a missing choice but preserves duplicate grants", async () => {
    const hud = setup();
    const calls = [], warnings = [];
    globalThis.ui = { notifications: { warn: message => warnings.push(message) } };
    hud.object.actor.toggleStatusEffect = async (id, opts) => calls.push([id, opts.active]);
    const event = { preventDefault() {}, stopPropagation() {} };
    await HUD.clearAll.call(hud, event);
    assert.deepEqual(calls, [["crippled", false]]);
    hud.object.actor.effects.push({ statuses: new Set(["crippled"]), origin: "Actor.x.Item.y" });
    await HUD.clearAll.call(hud, event);
    assert.equal(calls.length, 1);
    assert.ok(warnings[0].includes("crippled"));
});

test("fixed and wildcard token images keep a single leading slash and update randomImg", async () => {
    foundry.utils = { getProperty: (entry, path) => path.split(".").reduce((o, k) => o?.[k], entry),
        expandObject: data => data };
    const files = ["/tokens/Hero.webp"];
    const app = { getFiles: async () => files, addText() {} };
    const entry = { name: "Hero", prototypeToken: { texture: { src: files[0] }, randomImg: true } };
    const path = "prototypeToken.texture.src";
    const run = wildcard => UpdateImages.prototype.fixEntry.call(app, entry, path, "/tokens/", "Hero*", "token", wildcard);
    assert.deepEqual(await run(false), { [path]: files[0], "prototypeToken.randomImg": false });
    entry.prototypeToken.randomImg = false;
    assert.equal(await run(false), true);
    files.push("tokens/Hero2.webp");
    assert.deepEqual(await run(true), { [path]: "/tokens/{Hero,Hero2}.webp", "prototypeToken.randomImg": true });
});

test("updates during a pending HUD render trigger a final render with the saved list", async () => {
    const hud = setup();
    const seen = [];
    game.ready = true;
    globalThis.canvas = { tokens: { hud } };
    hud.rendered = true;
    hud.render = async () => {
        seen.push(Object.keys(hud._getStatusEffectChoices()));
        if (seen.length === 1) {
            await Promise.resolve();
            M.syncAdditionalEffects([rows[1]]);
        }
    };
    await M.refreshStatusHUD();
    assert.deepEqual(seen, [["crippled", "night-mark", "prone"], ["night-mark", "prone"]]);
});
