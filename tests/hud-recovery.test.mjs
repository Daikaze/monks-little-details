import test from "node:test";
import assert from "node:assert/strict";
import { BASIC_CONDITIONS } from "../js/status-rules.js";

const hooks = new Map();
class TokenHUD {
    _getStatusEffectChoices() { return this.choices; }
}
globalThis.Hooks = { on: (name, callback) => hooks.set(name, callback), once() {} };
globalThis.foundry = { applications: { hud: { TokenHUD }, api: {
    ApplicationV2: class {}, HandlebarsApplicationMixin: base => base
} } };
const { MonksLittleDetails: M } = await import("../monks-little-details.js");
const { HUDChanges: HUD } = await import("../js/hud-changes.js");
M._rejectlist = {};
M._onlylist = {};
const extras = ["bleeding", "concentrating", "sleeping"];
const custom = { id: "crippled", name: "Crippled", img: "custom.svg", changes: [
    { key: "system.attributes.movement.walk", type: "multiply", value: "0.5" },
    { key: "flags.midi-qol.disadvantage.save.dex", type: "custom", value: "1" }
] };
const settings = { "alter-hud": true, "basic-conditions": true, "sort-statuses": "columns" };
globalThis.game = { system: { id: "dnd5e" }, modules: new Map(), ready: true,
    i18n: { lang: "en", localize: s => s }, settings: { get: (_, key) => settings[key] } };
HUD.init();

const records = ids => Object.fromEntries([...ids].map(id => [id, { id, name: id, img: id + ".svg" }]));
function setup(type = "character") {
    M._addedStatuses.clear();
    settings["additional-effects"] = [structuredClone(custom)];
    settings["add-extra-statuses"] = true;
    settings["hud-extras"] = [...extras];
    const hud = new TokenHUD();
    hud.choices = records([...BASIC_CONDITIONS, ...extras]);
    hud.object = { actor: { type, isOwner: true, statuses: new Set(), effects: [] } };
    globalThis.CONFIG = { statusEffects: { ...hud.choices, ...records(["burning", "flying"]) } };
    return hud;
}
for (const type of ["character", "npc"]) {
    test(type + " sees 15 basic, three selected and one saved custom status after a missed sync", () => {
        const hud = setup(type);
        assert.equal(M.customStatuses()[0].id, "crippled");
        const result = hud._getStatusEffectChoices();
        assert.equal(Object.keys(result).length, 19);
        assert.deepEqual(new Set(Object.values(result).map(x => x.id)), new Set([...BASIC_CONDITIONS, ...extras, custom.id]));
        assert.deepEqual(CONFIG.statusEffects.crippled.changes, custom.changes);
        assert.equal(result.crippled.src, custom.img);
    });
}

test("a stale native list missing the selected extras gets only eligible entries", () => {
    const hud = setup();
    M.syncAdditionalEffects();
    hud.choices = records(BASIC_CONDITIONS);
    CONFIG.statusEffects.sleeping.hud = { actorTypes: ["npc"] };
    CONFIG.statusEffects.concentrating.hud = false;
    hud.object.actor.statuses.add("bleeding");
    const result = hud._getStatusEffectChoices();
    assert.equal(result.bleeding?.isActive, true);
    assert.ok(result.crippled);
    assert.ok(!result.concentrating && !result.sleeping && !result.burning);
    assert.equal(Object.keys(result).length, 17);
});

test("a copied registry with an empty module cache keeps existing actor status IDs", () => {
    const hud = setup();
    M.syncAdditionalEffects();
    CONFIG.statusEffects = structuredClone(CONFIG.statusEffects);
    M._addedStatuses.clear();
    hud.choices = structuredClone(CONFIG.statusEffects);
    assert.equal(hud._getStatusEffectChoices().crippled?.id, custom.id);
    assert.deepEqual(settings["additional-effects"], [custom]);
});

test("a later saved change is reflected even without an onChange event", () => {
    const hud = setup();
    M.syncAdditionalEffects();
    settings["additional-effects"] = [{ ...custom, name: "Updated" }, { id: "mark", name: "Mark" }];
    let choices = hud._getStatusEffectChoices();
    assert.equal(choices.crippled.title, "Updated");
    assert.equal(choices.mark.title, "Mark");
    hud.choices = choices;
    settings["additional-effects"] = [];
    choices = hud._getStatusEffectChoices();
    assert.ok(!choices.crippled && !choices.mark);
    assert.ok(!CONFIG.statusEffects.crippled && !CONFIG.statusEffects.mark);
});

test("disabling a saved custom status set does not affect the native extras or storage", () => {
    const hud = setup();
    M.syncAdditionalEffects();
    settings["add-extra-statuses"] = false;
    assert.equal(Object.keys(hud._getStatusEffectChoices()).length, 18);
    assert.deepEqual(settings["additional-effects"], [custom]);
    settings["add-extra-statuses"] = true;
    assert.equal(Object.keys(hud._getStatusEffectChoices()).length, 19);
});

test("a temporary ID conflict clears when its owner removes the foreign entry", () => {
    const hud = setup();
    const foreign = { id: "crippled", name: "Reserved" };
    CONFIG.statusEffects.crippled = foreign;
    M.syncAdditionalEffects();
    assert.ok(!hud._getStatusEffectChoices().crippled);
    assert.equal(CONFIG.statusEffects.crippled, foreign);
    delete CONFIG.statusEffects.crippled;
    assert.equal(hud._getStatusEffectChoices().crippled?.title, custom.name);
});

test("equivalent definitions without flags can be used without overwriting or deleting them", () => {
    const hud = setup();
    M.syncAdditionalEffects();
    const externalCopy = structuredClone(CONFIG.statusEffects.crippled);
    delete externalCopy.flags;
    CONFIG.statusEffects.crippled = externalCopy;
    assert.equal(hud._getStatusEffectChoices().crippled?.id, "crippled");
    M._addedStatuses.clear();
    M.syncAdditionalEffects();
    assert.equal(hud._getStatusEffectChoices().crippled?.id, "crippled");
    assert.equal(M.ownsStatus("crippled"), false);
    settings["additional-effects"] = [];
    assert.equal(hud._getStatusEffectChoices().crippled, undefined);
    assert.equal(CONFIG.statusEffects.crippled, externalCopy);
});

test("a conflicting effect with the same name and icon but different rules stays untouched", () => {
    const hud = setup();
    M.syncAdditionalEffects();
    const external = { ...custom, changes: [] };
    CONFIG.statusEffects.crippled = external;
    assert.equal(hud._getStatusEffectChoices().crippled, undefined);
    assert.equal(CONFIG.statusEffects.crippled, external);
    assert.deepEqual(settings["additional-effects"], [custom]);
});

test("opening and repeatedly reading an unchanged HUD never writes settings or schedules a render", async () => {
    const hud = setup();
    let renders = 0;
    hud.rendered = true;
    hud.render = () => { renders++; };
    globalThis.canvas = { tokens: { hud } };
    try {
        hud._getStatusEffectChoices();
        const definition = CONFIG.statusEffects.crippled;
        for (let i = 0; i < 50; i++) {
            assert.equal(Object.keys(hud._getStatusEffectChoices()).length, 19);
            assert.equal(CONFIG.statusEffects.crippled, definition);
        }
        await Promise.resolve();
        assert.equal(renders, 0);
        assert.deepEqual(settings["additional-effects"], [custom]);
    } finally { delete globalThis.canvas; }
});

test("restoring a missing status never double-encodes a description or mutates a prior effect", () => {
    const hud = setup();
    settings["additional-effects"][0].description = "One & two\nThree";
    M.syncAdditionalEffects();
    const applied = structuredClone(CONFIG.statusEffects.crippled);
    for (let i = 0; i < 3; i++) {
        delete CONFIG.statusEffects.crippled;
        hud._getStatusEffectChoices();
        assert.equal(CONFIG.statusEffects.crippled.description, "<p>One &amp; two<br>Three</p>");
    }
    settings["additional-effects"][0].description = "";
    hud._getStatusEffectChoices();
    assert.equal(CONFIG.statusEffects.crippled.description, undefined);
    assert.equal(applied.description, "<p>One &amp; two<br>Three</p>");
});
