// The standard D&D conditions. HUD filtering never changes the system registry or an actor.
export const BASIC_CONDITIONS = new Set([
    "blinded", "charmed", "deafened", "exhaustion", "frightened",
    "grappled", "incapacitated", "invisible", "paralyzed", "petrified",
    "poisoned", "prone", "restrained", "stunned", "unconscious"
]);

export const CHANGE_TYPES = {
    custom: "Custom", add: "Add", subtract: "Subtract", multiply: "Multiply",
    override: "Override", upgrade: "Upgrade", downgrade: "Downgrade"
};
export const UNITS = {
    unlimited: "Until removed", rounds: "Rounds", turns: "Turns", seconds: "Seconds",
    minutes: "Minutes", hours: "Hours", days: "Days", months: "Months", years: "Years"
};
export const FALLBACK_ICON = "icons/svg/aura.svg";
const OLD_TYPES = ["custom", "multiply", "add", "downgrade", "upgrade", "override"];
const UNSAFE_PART = new Set(["__proto__", "prototype", "constructor"]);

export function basicOrSelected(id, selected, owned) {
    return BASIC_CONDITIONS.has(id) || selected.has(id) || owned.has(id);
}

export function changeType(rule) {
    if (rule.key?.startsWith("flags.midi-qol.")) return "custom";
    return rule.type || OLD_TYPES[rule.mode] || "custom";
}

export function validId(id) {
    return /^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/.test(id)
        && !Object.hasOwn(Object.prototype, id) && !id.split(".").some(part => UNSAFE_PART.has(part));
}

// Remove only exact built-in rows from 14.03. User-edited or unrelated entries survive.
export function userStatuses(rows, legacyDefaults) {
    if (!Array.isArray(rows)) return [];
    return rows.filter(row => row && !(Object.keys(row).every(k => ["id", "name", "img"].includes(k))
        && legacyDefaults.some(old => old.id === row.id && old.img === row.img && old.name === row.name)));
}

export function validKey(key) {
    return typeof key === "string" && /^(system|flags|ATL)\.[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/.test(key)
        && !key.split(".").some(part => UNSAFE_PART.has(part)) && key !== "flags.midi-qol";
}

export function prepareRule(raw) {
    const key = String(raw.key ?? "").trim();
    const value = String(raw.value ?? "").trim();
    if (!validKey(key)) throw new Error("Enter a field path starting with system., flags. or ATL.");
    if (!value) throw new Error("Each change needs a value.");
    const type = changeType({ ...raw, key });
    if (!Object.hasOwn(CHANGE_TYPES, type)) throw new Error("Choose a supported change mode.");
    const change = { key, type, value };
    if (raw.priority != null && String(raw.priority).trim() !== "") {
        const priority = Number(raw.priority);
        if (!Number.isSafeInteger(priority)) throw new Error("Priority must be a whole number.");
        change.priority = priority;
    }
    if (raw.phase) change.phase = raw.phase;
    return change;
}

export function prepareStatus(row) {
    const name = String(row.name ?? "").trim();
    if (!name) throw new Error("Enter a status name.");
    const img = String(row.img ?? "").trim() || FALLBACK_ICON;
    const changes = Array.from(row.changes ?? [], prepareRule);
    const result = { ...row, name, img, changes };
    const description = String(row.description ?? "").replace(/\r\n?/g, "\n").trim();
    if (description) result.description = description;
    else delete result.description;
    const units = row.duration?.units ?? "unlimited";
    if (units === "unlimited") delete result.duration;
    else {
        const value = Number(row.duration.value);
        if (!Object.hasOwn(UNITS, units) || !Number.isSafeInteger(value) || value <= 0)
            throw new Error("Duration must be a positive whole number.");
        result.duration = { units, value };
    }
    return result;
}

// Native v14 status data is copied into the actor's ActiveEffect by fromStatusEffect.
// Do not modify the stored template, an existing effect, or a flag on the base actor.
export function activeStatus(row) {
    const prepared = prepareStatus(row);
    // Store plain text in settings. Only the native ActiveEffect field expects HTML.
    if (prepared.description) {
        const text = prepared.description.replaceAll("&", "&amp;").replaceAll("<", "&lt;")
            .replaceAll(">", "&gt;").replaceAll("\n", "<br>");
        prepared.description = "<p>" + text + "</p>";
    }
    // Keep the marker in a namespaced flag so a cloned registry remains identifiable.
    const flags = { ...prepared.flags, "monks-little-details": {
        ...prepared.flags?.["monks-little-details"], statusId: prepared.id
    }};
    return { ...prepared, flags, transfer: false, disabled: false, hud: true };
}

export function ruleGroups() {
    const group = (name, rules) => ({ name, rules });
    const native = (label, key, type, value) => ({ label, key, type, value });
    const midi = (label, suffix) => native(label, "flags.midi-qol." + suffix, "custom", "1");
    const groups = [
        group("D&D 5e", [
            native("Walking speed × 0.5", "system.attributes.movement.walk", "multiply", "0.5"),
            native("Walking speed = 0", "system.attributes.movement.walk", "override", "0"),
            native("Walking speed bonus", "system.attributes.movement.walk", "add", "10"),
            native("Armor Class bonus", "system.attributes.ac.bonus", "add", "1")
        ])
    ];
    for (const [mode, title] of [["advantage", "Advantage"], ["disadvantage", "Disadvantage"]]) {
        const rules = [
            midi("All attacks", mode + ".attack.all"),
            midi("Attacks against this creature", "grants." + mode + ".attack.all"),
            midi("All saving throws", mode + ".save.all"),
            midi("All ability checks", mode + ".check.all"),
            midi("All skill checks", mode + ".skill.all"),
            midi("Concentration checks", mode + ".concentration")
        ];
        for (const [key, ability] of Object.entries({str:"Strength", dex:"Dexterity", con:"Constitution",
            int:"Intelligence", wis:"Wisdom", cha:"Charisma"})) {
            rules.push(midi(ability + " saves", mode + ".save." + key));
            rules.push(midi(ability + " checks", mode + ".check." + key));
        }
        groups.push(group("Midi-QOL · " + title, rules));
    }
    return groups;
}
