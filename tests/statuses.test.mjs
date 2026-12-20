import test from "node:test";
import assert from "node:assert/strict";
import {
    BASIC_CONDITIONS, activeStatus, prepareRule, prepareStatus, ruleGroups, userStatuses, validId
} from "../js/status-rules.js";

globalThis.Hooks = { on() {}, once() {} };
globalThis.foundry = { applications: { api: { ApplicationV2: class {}, HandlebarsApplicationMixin: base => base } } };
const { MonksLittleDetails: M } = await import("../monks-little-details.js");
const { HUDChanges: HUD } = await import("../js/hud-changes.js");
const { LEGACY_STATUSES } = await import("../settings.js");
const { EditEffects } = await import("../apps/edit-effects.js");
const settings = { "basic-conditions": true, "add-extra-statuses": true, "hud-extras": [], "sort-statuses": "columns" };
globalThis.game = { system:{id:"dnd5e"}, settings:{get:(_,key)=>settings[key]}, i18n:{localize:k=>k,lang:"en"} };
M._rejectlist = {};
M._onlylist = {};
const basic = [...BASIC_CONDITIONS];
const statuses = (...ids) => Object.fromEntries(ids.map(id=>[id,{id,name:id}]));

test("D&D HUD keeps standard conditions and only selected extras, without changing system data", () => {
    const core = statuses(...basic, "dead", "bleeding", "concentrating", "module1");
    globalThis.CONFIG = {statusEffects:core};
    assert.equal(basic.length, 15);
    assert.deepEqual(Object.keys(HUD.statusChoices(core)), basic);
    settings["hud-extras"] = ["dead"];
    assert.equal(HUD.statusChoices(core, false).dead, core.dead);
    assert.equal(HUD.statusChoices(core).bleeding, undefined);
    assert.equal(Object.keys(core).length,19);
    settings["basic-conditions"] = false;
    assert.equal(Object.keys(HUD.statusChoices(core)).length,19);
    settings["basic-conditions"] = true;
    settings["hud-extras"] = [];
    game.system.id = "pf2e";
    assert.equal(Object.keys(HUD.statusChoices(core)).length,19);
    game.system.id = "dnd5e";
});

test("stock entries are filtered without discarding edited rows or altering stored data", () => {
    const old = LEGACY_STATUSES.find(entry=>entry.id==="rage");
    const rows = [...LEGACY_STATUSES, {...old,name:"Fury"}, {...old,img:"my.svg"}, {...old,changes:[]}, {id:"crippled",name:"Crippled"}];
    assert.deepEqual(userStatuses(rows,LEGACY_STATUSES),rows.slice(-4));
    assert.equal(rows.length,18);
});

test("custom status carries multiple v14 changes into the HUD registry and preserves actor data", () => {
    const core = statuses(...basic, "dead");
    globalThis.CONFIG = {statusEffects:core};
    const row = { id:"crippled", name:"Crippled", img:"limp.svg", duration:{units:"rounds",value:"3"}, changes:[
        {key:"system.attributes.movement.walk",type:"multiply",value:0.5},
        {key:"flags.midi-qol.disadvantage.save.dex",type:"override",value:"1",priority:"0"}
    ]};
    M.syncAdditionalEffects([...LEGACY_STATUSES,row]);
    const entry = HUD.statusChoices(core).crippled;
    assert.equal(Object.keys(HUD.statusChoices(core)).length,16);
    assert.equal(entry.transfer,false);
    assert.deepEqual(entry.duration,{units:"rounds",value:3});
    assert.deepEqual(entry.changes,[
        {key:"system.attributes.movement.walk",type:"multiply",value:"0.5"},
        {key:"flags.midi-qol.disadvantage.save.dex",type:"custom",value:"1",priority:0}
    ]);
    assert.equal(row.changes[1].type,"override");
    assert.equal(entry.img, "limp.svg");
    assert.equal(core.rage,undefined);
    M.syncAdditionalEffects([]);
    assert.equal(core.crippled,undefined);
    assert.equal(entry.changes.length,2);
    assert.ok(core.dead);
});

test("all built-in rules produce a valid change, including the native v14 custom type", () => {
    const choices=ruleGroups().flatMap(g=>g.rules);
    assert.equal(choices.length,40);
    assert.equal(new Set(choices.map(c=>c.key+":"+c.type)).size,40);
    for(const choice of choices){
        const rule=prepareRule(choice);
        if(choice.key.startsWith("flags.midi-qol.")) assert.equal(rule.type,"custom");
        assert.ok(!Object.hasOwn(rule,"mode"));
    }
    assert.equal(prepareRule({key:"system.bonuses.abilities.save",mode:2,value:"1d4"}).type,"add");
    assert.equal(activeStatus({id:"mark",name:"Mark"}).duration,undefined);
});

test("invalid paths and durations are rejected before saving, blank priority defaults to Foundry", () => {
    assert.equal(validId("__proto__"),false);
    assert.equal(validId("my.condition"),true);
    for(const key of ["", "system.__proto__.x", "flags.constructor.a","flags.midi-qol","other.name"]) {
        assert.throws(()=>prepareRule({key,value:"1"}));
    }
    assert.throws(()=>prepareStatus({name:"Test",duration:{units:"rounds",value:"0"}}));
    assert.throws(()=>prepareRule({key:"system.test",value:"1",priority:"1.2"}));
    assert.equal(prepareRule({key:"system.test",value:"0",priority:""}).priority,undefined);
});

test("HUD fits 15 basic and 43 expanded choices with a separate clear row", () => {
    assert.deepEqual(HUD.gridSize(15,1200,true),{columns:3,rows:6});
    assert.deepEqual(HUD.gridSize(43,1200,true),{columns:4,rows:12});
    for(const width of [320,480,768,1920]) for(let n=1;n<100;n++) for(const clear of [false,true]) {
        const {columns,rows}=HUD.gridSize(n,width,clear);
        assert.ok((rows-Number(clear))*columns>=n);
        assert.ok(columns<=4 && columns>=1);
    }
});

test("non-GM cannot submit an effects settings write", async () => {
    game.user={isGM:false};
    await EditEffects.onSubmitDocumentForm.call({_update(){assert.fail("draft write should not run")}});
});

test("optional descriptions leave old statuses and status rules unchanged", () => {
    const row = { id: "mark", name: "Mark", changes: [{ key: "flags.midi-qol.advantage.attack.all", type: "custom", value: "1" }] };
    assert.deepEqual(activeStatus({ ...row, description: "  \n " }), activeStatus(row));
    assert.deepEqual(activeStatus({ ...row, description: "Text" }).changes, row.changes);
    assert.ok(!("description" in prepareStatus(row)));
});

test("descriptions persist as plain text with safe line breaks in the native HTML field", () => {
    const text = "Скорост < 10 & сила > 3.\n</textarea><b>Text</b>";
    const row = { id: "mark", name: "Mark", description: "  " + text.replace("\n", "\r\n") + "  " };
    const saved = prepareStatus(row);
    assert.equal(saved.description, text);
    assert.equal(activeStatus(saved).description,
        "<p>Скорост &lt; 10 &amp; сила &gt; 3.<br>&lt;/textarea&gt;&lt;b&gt;Text&lt;/b&gt;</p>");
    assert.equal(saved.description, text);
    assert.deepEqual(prepareStatus(saved), saved);
});
