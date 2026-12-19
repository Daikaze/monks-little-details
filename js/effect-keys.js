import { ruleGroups, validKey } from "./status-rules.js";

const presets = ruleGroups().flatMap(group => group.rules.map(rule => ({
    ...rule, label: group.name + " · " + rule.label
})));

function readList(source, add) {
    if (!source || typeof source !== "object") return;
    const entries = source instanceof Map ? source.entries() : source instanceof Set
        ? [...source].entries() : Object.entries(source);
    for (const [id, spec] of entries) {
        const key = typeof spec === "string" && validKey(spec) ? spec
            : spec?.fieldSpec ?? spec?.key ?? id;
        const label = typeof spec === "string" && spec !== key ? spec : spec?.label;
        add(key, label);
    }
}

// Read only field definitions and keys. No actor values or effect formulas enter the index.
export function effectKeys(runtime = globalThis) {
    const { game, CONFIG, DAE, MidiQOL } = runtime;
    const rows = [...presets];
    const seen = new Set(rows.map(row => row.key));
    function add(key, label) {
        if (typeof key !== "string" || seen.has(key) || !validKey(key)) return;
        seen.add(key);
        const title = typeof label === "string" ? label : "";
        rows.push({ key, label: title, type: /^(system|ATL)\./.test(key) ? "override" : "custom", value: key === "flags.midi-qol.OverTime" ? "" : "1" });
    }
    function midi(suffix, label) { add("flags.midi-qol." + suffix, "Midi-QOL · " + label); }
    for (const [name, title] of [["advantage", "Advantage"], ["disadvantage", "Disadvantage"]]) {
        midi(name + ".all", title + " on d20 rolls");
        midi(name + ".deathSave", title + " on death saves");
        midi(name + ".tool.all", title + " on tool checks");
        for (const [id, skill] of Object.entries(CONFIG?.DND5E?.skills ?? {})) {
            const skillName = typeof skill === "string" ? skill : skill?.label || id;
            midi(name + ".skill." + id, title + " · " + skillName);
        }
        for (const [attack, label] of Object.entries({ mwak:"Melee weapon", rwak:"Ranged weapon",
            msak:"Melee spell", rsak:"Ranged spell" })) {
            midi(name + ".attack." + attack, title + " · " + label + " attacks");
            midi("grants." + name + ".attack." + attack, title + " · " + label + " attacks against you");
        }
    }
    for (const roll of ["attack", "save", "check", "skill"]) {
        for (const [key, label] of [["fail","Automatic failure"],["success","Automatic success"],
            ["noAdvantage","Cancel advantage"],["noDisadvantage","Cancel disadvantage"]]) {
            midi(key + "." + roll + ".all", label + " · " + roll + " rolls");
        }
    }
    for (const ability of ["str","dex","con","int","wis","cha"]) {
        midi("fail.save." + ability, "Automatic failure · " + ability.toUpperCase() + " saves");
        midi("success.save." + ability, "Automatic success · " + ability.toUpperCase() + " saves");
    }
    midi("critical.all", "Critical hits");
    midi("noCritical.all", "Prevent critical hits");
    midi("grants.critical.all", "Attacks against this creature are critical hits");
    midi("uncanny-dodge", "Halve incoming damage");
    midi("ignoreNearbyFoes", "Ignore nearby enemies on ranged attacks");
    midi("sharpShooter", "Ignore long range disadvantage");
    midi("concentrationSaveBonus", "Bonus to concentration saves");
    midi("deathSaveBonus", "Bonus to death saves");
    midi("OverTime", "Turn start or end · enter the OverTime formula as the value");
    for (const id of ["walk","fly","climb","swim","burrow","bonus"]) add("system.attributes.movement." + id, "Movement · " + id);

    // Registry availability varies across DAE and Midi-QOL releases. Each source is optional.
    const optional = callback => { try { callback(); } catch { /* Other providers remain available. */ } };
    optional(() => {
        if (game?.modules?.get("ATL")?.active) {
            for (const part of ["dim", "bright", "darkness.min", "darkness.max", "angle", "color", "luminosity"])
                add("ATL.light." + part, "Active Token Effects · Light");
        }
    });
    for (const [moduleId, api] of [["dae", DAE], ["midi-qol", MidiQOL]]) {
        optional(() => {
            const mod = game?.modules?.get(moduleId);
            if (mod?.active === false) return;
            for (const source of new Set([api, mod?.api])) {
                if (!source) continue;
                optional(() => readList(source.midiFlags, add));
                optional(() => readList(source.otherFields, add));
                optional(() => {
                    const specs = source.ValidSpec?.specs ?? source.validSpec?.specs ?? source.specs;
                    for (const kind of ["union", "character", "npc"]) {
                        const group = specs?.[kind] ?? specs?.get?.(kind);
                        readList(group?.allSpecsObj ?? group?.allSpecs, add);
                    }
                    readList(specs?.allSpecsObj ?? specs?.allSpecs, add);
                });
            }
        });
    }
    function walkFields(fields, prefix, depth) {
        if (depth > 8) return;
        for (const [name, field] of Object.entries(fields ?? {})) {
            const key = prefix + "." + name;
            if (field?.fields) walkFields(field.fields, key, depth + 1);
            else if (!field?.element) add(key, field?.label);
        }
    }
    for (const kind of ["character", "npc"]) optional(() =>
        walkFields(CONFIG?.Actor?.dataModels?.[kind]?.schema?.fields, "system", 0));
    optional(() => {
        for (const status of Object.values(CONFIG?.statusEffects ?? {})) {
            for (const change of status?.changes ?? []) add(change.key, status.name);
        }
    });
    optional(() => {
        for (const effect of runtime.canvas?.tokens?.controlled?.[0]?.actor?.effects ?? []) {
            for (const change of effect.changes ?? []) add(change.key, effect.name);
        }
    });
    return rows.map(row => ({ ...row, path: row.key.toLowerCase(), text: row.label.toLowerCase() }));
}

export function searchKeys(rows, query) {
    const phrase = query.trim().toLowerCase();
    if (!phrase) return rows;
    const terms = phrase.split(/\s+/);
    const matches = [];
    for (const row of rows) {
        const { path, text } = row;
        let score = path === phrase ? 1000 : path.startsWith(phrase) ? 100 : 0;
        for (const term of terms) {
            if (path.startsWith("flags." + term)) score += 40;
            else if (path.startsWith(term) || path.includes("." + term)) score += 25;
            else if (path.includes(term)) score += 10;
            else if (text.includes(term)) score += 5;
            else { score = -1; break; }
        }
        if (score >= 0) matches.push({ row, score });
    }
    return matches.sort((a,b) => b.score - a.score).map(match => match.row);
}

export function draftRule(key, selected) {
    key = key.trim();
    const matches = presets.filter(rule => rule.key === key);
    const choice = selected?.key === key ? selected : matches.length === 1 ? matches[0] : null;
    return { key, type: choice?.type ?? (/^(system|ATL)\./.test(key) ? "override" : "custom"),
        value: key === "flags.midi-qol.OverTime" ? "" : choice?.value ?? "1" };
}
