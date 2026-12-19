import { MonksLittleDetails as M, setting, i18n } from "../monks-little-details.js";
import {
    BASIC_CONDITIONS, CHANGE_TYPES, UNITS, FALLBACK_ICON, changeType, prepareStatus, ruleGroups, validId
} from "../js/status-rules.js";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;
const MODULE = "monks-little-details";
const PRESETS = ruleGroups();
const RULES = PRESETS.flatMap(group => group.rules);

function optionalStatuses() {
    return Object.entries(CONFIG.statusEffects ?? {}).flatMap(([key, status]) => {
        const id = status?.id ?? key;
        if (!status || status.hud === false || BASIC_CONDITIONS.has(id) || M._addedStatuses.get(id) === status) return [];
        const name = i18n(status.name || status.label || id);
        return [{ id, name, img: status.img || status.icon || FALLBACK_ICON }];
    }).sort((a, b) => a.name.localeCompare(b.name, game.i18n.lang));
}

function newRule(index) {
    if (index === "" || index == null) return { key: "", type: "custom", value: "1" };
    const { key, type, value } = RULES[Number(index)];
    return { key, type, value };
}

function groupsForForm() {
    return PRESETS.map(group => ({
        name: group.name,
        rules: group.rules.map(rule => ({ label: rule.label, index: RULES.indexOf(rule) }))
    }));
}

export class EditEffects extends HandlebarsApplicationMixin(ApplicationV2) {
    constructor(...args) {
        super(...args);
        this.effects = foundry.utils.duplicate(M.customStatuses());
        this.extras = new Set(setting("hud-extras") ?? []);
        this.enabled = setting("add-extra-statuses");
        this.expanded = new Set();
        this.optionsExpanded = false;
    }

    static DEFAULT_OPTIONS = {
        id: "edit-effects",
        tag: "form",
        classes: ["edit-effects", "monks-little-details"],
        window: {
            contentClasses: ["standard-form"],
            icon: "fa-solid fa-list-check",
            resizable: true,
            title: "MonksLittleDetails.EditEffects"
        },
        actions: {
            addEffect: EditEffects.addEffect,
            deleteEffect: EditEffects.removeEffect,
            addChange: EditEffects.addChange,
            removeChange: EditEffects.removeChange,
            clearExtras: EditEffects.clearExtras
        },
        form: { closeOnSubmit: false, handler: EditEffects.onSubmitDocumentForm },
        position: { width: 820, height: 610 }
    };

    static PARTS = {
        main: {
            root: true,
            template: "modules/monks-little-details/templates/edit-effects.html",
            scrollable: [".mld-scroll"]
        }
    };

    async _prepareContext(options) {
        const context = await super._prepareContext(options);
        const dnd = game.system.id === "dnd5e";
        return Object.assign(context, {
            dnd, restrictedHUD: dnd && setting("basic-conditions"),
            enabled: this.enabled, optionsExpanded: this.optionsExpanded,
            midi: !!game.modules.get("midi-qol")?.active,
            dae: !!game.modules.get("dae")?.active,
            extras: dnd ? optionalStatuses().map(entry => ({ ...entry, selected: this.extras.has(entry.id) })) : [],
            units: UNITS, modes: CHANGE_TYPES, groups: groupsForForm(),
            effects: this.effects.map(row => ({
                ...row, open: this.expanded.has(row.id), img: row.img || FALLBACK_ICON,
                unit: row.duration?.units || "unlimited",
                amount: row.duration?.value ?? 1,
                changes: (row.changes || []).map(rule => ({ ...rule, type: changeType(rule) })),
                conflict: !!M.statusConfig(row.id) && !M._addedStatuses.has(row.id)
            }))
        });
    }

    // Snapshot the complete draft before adding or removing anything, including closed rows.
    _update() {
        const form = this.form;
        const data = new foundry.applications.ux.FormDataExtended(form);
        const previous = new Map(this.effects.map(effect => [effect.id, effect]));
        const inputs = foundry.utils.expandObject(data.object)?.effects ?? {};
        this.effects = Object.values(inputs).map(input => {
            const row = { ...previous.get(input.id), ...input };
            if (input.unit != null) {
                row.duration = { units: input.unit, value: input.amount };
                delete row.unit;
                delete row.amount;
                row.changes = Object.values(input.changes ?? {}).map((rule, index) => {
                    const old = previous.get(input.id)?.changes?.[index];
                    return old?.phase ? { ...rule, phase: old.phase } : rule;
                });
            }
            return row;
        });
        if (!form) return;
        this.expanded = new Set(Array.from(form.querySelectorAll("li.effect > details[open]"),
            details => details.parentElement.dataset.effectId));
        this.optionsExpanded = !!form.querySelector(".mld-extras")?.open;
        const enable = form.querySelector("[data-enable-custom]");
        if (enable) this.enabled = enable.checked;
        for (const input of form.querySelectorAll("[data-extra-id]")) {
            if (input.checked) this.extras.add(input.dataset.extraId);
            else this.extras.delete(input.dataset.extraId);
        }
    }

    static async onSubmitDocumentForm() {
        if (!game.user.isGM || this.submitting) return;
        this.submitting = true;
        try {
            this._update();
            const rows = this.effects.map(row => {
                try { return prepareStatus(row); }
                catch (err) { throw new Error((row.name || row.id) + " — " + err.message); }
            });
            if (rows.some(row => row.changes.some(change => change.key.startsWith("flags.midi-qol.")))
                && !game.modules.get("midi-qol")?.active) {
                ui.notifications.warn("Midi-QOL is inactive. Its rules will be saved but cannot automate rolls yet.");
            }
            if (game.system.id === "dnd5e") {
                await game.settings.set(MODULE, "hud-extras", [...this.extras]);
            }
            await game.settings.set(MODULE, "additional-effects", rows);
            if (this.enabled !== setting("add-extra-statuses")) {
                await game.settings.set(MODULE, "add-extra-statuses", this.enabled);
            }
            M.syncAdditionalEffects(rows);
            ui.notifications.info("Statuses saved. Remove and reapply existing effects to use edited rules.");
            await this.close();
        } catch (error) {
            ui.notifications.error(error.message);
        } finally {
            this.submitting = false;
        }
    }

    static async addEffect() {
        const content = await foundry.applications.handlebars.renderTemplate(
            "modules/monks-little-details/templates/add-effect.hbs", { groups: groupsForForm() }
        );
        const draft = await foundry.applications.api.DialogV2.prompt({
            window: { title: "New status" }, position: { width: 470 }, content, rejectClose: false,
            ok: {
                label: "Add status", icon: "fa-solid fa-plus",
                callback: (event, button) => {
                    const field = key => button.form.querySelector('[name="' + key + '"]')?.value?.trim() || "";
                    const name = field("name");
                    const generated = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
                    const id = field("id") || generated || "mld-" + foundry.utils.randomID(10);
                    const preset = field("preset");
                    return { id, name, img: field("img") || FALLBACK_ICON,
                        changes: preset === "none" ? [] : [newRule(preset)] };
                }
            }
        });
        if (!draft) return;
        this._update();
        if (!draft.name || !validId(draft.id)) {
            return ui.notifications.warn("Enter a name and a valid ID with letters, digits, hyphens or underscores.");
        }
        if (this.effects.some(row => row.id === draft.id) || M.statusConfig(draft.id)
            || (game.system.id === "dnd5e" && BASIC_CONDITIONS.has(draft.id))) {
            return ui.notifications.warn("This status ID is in use. Give the new status a different ID.");
        }
        this.enabled = true;
        this.effects.unshift(draft);
        this.expanded.add(draft.id);
        await this.render({ force: true });
        this.form?.querySelector(".effects-list > li")?.scrollIntoView?.({ block: "nearest" });
    }

    static removeEffect(event, target) {
        this._update();
        const id = (target ?? event.target).closest("li.effect")?.dataset.effectId;
        if (!id) return;
        this.effects = this.effects.filter(effect => effect.id !== id);
        this.expanded?.delete(id);
        this.render({ force: true });
    }

    static addChange(event, target) {
        const item = (target ?? event.target).closest("li.effect");
        const preset = item.querySelector("[data-preset]").value;
        this._update();
        const row = this.effects.find(entry => entry.id === item.dataset.effectId);
        if (!row) return;
        (row.changes ??= []).push(newRule(preset));
        this.expanded.add(row.id);
        this.render({ force: true });
    }

    static removeChange(event, target) {
        const button = target ?? event.target.closest("[data-index]");
        const id = button.closest("li.effect").dataset.effectId;
        this._update();
        this.effects.find(row => row.id === id)?.changes?.splice(Number(button.dataset.index), 1);
        this.render({ force: true });
    }

    static clearExtras() {
        this._update();
        this.extras.clear();
        this.render({ force: true });
    }
}
