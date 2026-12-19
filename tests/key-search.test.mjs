import test from "node:test";
import assert from "node:assert/strict";
import { effectKeys, searchKeys, draftRule } from "../js/effect-keys.js";
import { prepareRule } from "../js/status-rules.js";

const rows = effectKeys({});
test("partial and multi-word searches work without external modules", () => {
    assert.ok(searchKeys(rows, "mi")[0].key.startsWith("flags.midi-qol."));
    assert.equal(searchKeys(rows,"  DEX   MiDi diS  ")[0].key, "flags.midi-qol.disadvantage.save.dex");
    assert.equal(searchKeys(rows,"ac bonus")[0].key, "system.attributes.ac.bonus");
    assert.equal(searchKeys(rows,"flags.midi-qol.advantage.attack.all")[0].key,"flags.midi-qol.advantage.attack.all");
    assert.equal(searchKeys(rows,"midi [invalid").length,0);
    assert.ok(rows.every(rule => !rule.key.includes("__proto__")));
});
test("walking speed variants with the same key retain different defaults", () => {
    const choices = searchKeys(rows,"walking speed");
    assert.deepEqual(choices.map(entry => draftRule(entry.key,entry).value),["0.5","0","10"]);
    assert.deepEqual(choices.map(entry => draftRule(entry.key,entry).type),["multiply","override","add"]);
});
test("free text overrides the last suggestion and keeps case", () => {
    const entry = searchKeys(rows,"walking speed")[0];
    const raw = draftRule("  flags.midi-qol.myCustomKey  ",entry);
    assert.deepEqual(prepareRule(raw), {key:"flags.midi-qol.myCustomKey",type:"custom",value:"1"});
    assert.equal(draftRule("").key,"");
    assert.equal(draftRule("flags.midi-qol.OverTime").value,"");
    assert.throws(()=>prepareRule(draftRule("flags.__proto__.bad")));
});
test("optional DAE specs, Midi flags, schemas and selected token effects are merged and deduplicated", () => {
    const runtime={
        DAE:{ValidSpec:{specs:{union:{allSpecsObj:{"flags.test.dae":{label:"Special field"}}}}}},
        MidiQOL:{midiFlags:["flags.midi-qol.customKey","flags.midi-qol.advantage.attack.all"]},
        CONFIG:{Actor:{dataModels:{npc:{schema:{fields:{physical:{fields:{score:{label:"Test"}}}}}}}},
            statusEffects:{marked:{name:"Mark",changes:[{key:"flags.test.dae"}]}}},
        canvas:{tokens:{controlled:[{actor:{effects:[{name:"Aura",changes:[{key:"flags.foo.test",value:"private formula"}]}]}}]}},
        game:{modules:new Map([["ATL",{active:true}]])}
    };
    const catalog=effectKeys(runtime);
    for(const key of ["system.physical.score","flags.test.dae","flags.midi-qol.customKey",
        "flags.midi-qol.advantage.attack.all","flags.foo.test","ATL.light.darkness.min"])
        assert.equal(catalog.filter(x=>x.key===key).length,1,key);
    assert.equal(searchKeys(catalog,"special field")[0].key,"flags.test.dae");
    assert.ok(!JSON.stringify(catalog).includes("private formula"));
    assert.equal(prepareRule(draftRule("ATL.light.dim")).type,"override");
});
test("an inaccessible optional provider does not interrupt ordinary searches", () => {
    const options = effectKeys({DAE:{get ValidSpec() { throw Error("not available"); }}});
    assert.equal(searchKeys(options,"dex dis midi")[0].key,"flags.midi-qol.disadvantage.save.dex");
});
