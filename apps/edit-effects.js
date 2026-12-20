import { bindEffectKeys, readEffectKey } from "../js/key-input.js";
import { MonksLittleDetails as M, setting, i18n } from "../monks-little-details.js";
import {
    BASIC_CONDITIONS, CHANGE_TYPES, UNITS, FALLBACK_ICON, changeType, prepareStatus, validId
} from "../js/status-rules.js";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;
const MODULE = "monks-little-details";

function optionalStatuses() {
    return Object.entries(CONFIG.statusEffects ?? {}).flatMap(([key, status]) => {
        const id = status?.id ?? key;
        if (!status || status.hud === false || BASIC_CONDITIONS.has(id) || M.ownsStatus(id, status) || M.statusAvailable(id)) return [];
        const name = i18n(status.name || status.label || id);
        return [{ id, name, img: status.img || status.icon || FALLBACK_ICON }];
    }).sort((a, b) => a.name.localeCompare(b.name, game.i18n.lang));
}

export class EditEffects extends HandlebarsApplicationMixin(ApplicationV2) {
    constructor(...args) {
        super(...args);
        this.effects = foundry.utils.duplicate(M.customStatuses());
        this.pendingRules = new Map();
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
            units: UNITS, modes: CHANGE_TYPES,
            effects: this.effects.map(row => ({
                ...row, open: this.expanded.has(row.id), img: row.img || FALLBACK_ICON,
                unit: row.duration?.units || "unlimited",
                amount: row.duration?.value ?? 1,
                changes: (row.changes || []).map(rule => ({ ...rule, type: changeType(rule) })),
                pending: this.pendingRules.get(row.id)?.key,
                conflict: !!M.statusConfig(row.id) && !M.statusAvailable(row.id)
            }))
        });
    }

    _onRender(context, options) {
        super._onRender(context, options);
        // Populate as text, even when the description contains markup or closing tags.
        for (const [index, row] of this.effects.entries()) {
            const field = this.form?.querySelector(`textarea[name="effects.${index}.description"]`);
            if (field) field.value = row.description ?? "";
        }
        bindEffectKeys(this.form);
        if (!this._mldBoundForms) this._mldBoundForms = new WeakSet();
        if (this.form && !this._mldBoundForms.has(this.form)) {
            this._mldBoundForms.add(this.form);
            const dirty = () => { this._mldDirty = true; };
            this.form.addEventListener("input", dirty);
            this.form.addEventListener("change", dirty);
        }
    }

    // Snapshot the complete draft before adding or removing anything, including closed rows.
    _update() {
        const form = this.form;
        const data = new foundry.applications.ux.FormDataExtended(form);
        const previous = new Map(this.effects.map(effect => [effect.id, effect]));
        const inputs = foundry.utils.expandObject(data.object)?.effects ?? {};
        const rows = Object.values(inputs);
        // Never replace the saved list with a partial form (failed render or stale window).
        if (rows.length !== this.effects.length || new Set(rows.map(input => input.id)).size !== rows.length
            || rows.some(input => !previous.has(input.id))) {
            throw new Error("The status list has changed. Reopen Edit Effects before saving.");
        }
        this.effects = rows.map(input => {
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
        for (const item of form.querySelectorAll("li.effect[data-effect-id]")) {
            const field = item.querySelector("[data-new-change]");
            const id = item.dataset.effectId;
            if (!field?.value.trim()) this.pendingRules.delete(id);
            else this.pendingRules.set(id, readEffectKey(field, this.pendingRules.get(id)));
        }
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

    async close(options = {}) {
        if (this._mldSaving) return;
        if (this._mldDirty && this.rendered && game.user.isGM) {
            const choice = await foundry.applications.api.DialogV2.wait({
                window: { title: "Unsaved status changes" },
                content: "<p>Save your changes to the token HUD before closing?</p>",
                rejectClose: false,
                buttons: [
                    { action: "save", label: "Save Changes", default: true, callback: () => "save" },
                    { action: "discard", label: "Discard", callback: () => "discard" },
                    { action: "back", label: "Keep Editing", callback: () => "back" }
                ]
            });
            if (choice === "save") return EditEffects.onSubmitDocumentForm.call(this);
            if (choice !== "discard") return;
        }
        return super.close(options);
    }

    static async onSubmitDocumentForm() {
        if (!game.user.isGM || this._mldSaving) return;
        this._mldSaving = true;
        try {
            this._update();
            const rows = this.effects.map(row => {
                const pending = this.pendingRules.get(row.id);
                try {
                    const status = pending ? { ...row, changes: [...(row.changes || []), pending] } : row;
                    return prepareStatus(status);
                } catch (err) {
                    const item = Array.from(this.form.querySelectorAll("li.effect")).find(el => el.dataset.effectId === row.id);
                    item?.querySelector("details")?.setAttribute("open", "");
                    item?.scrollIntoView?.({ block: "nearest" });
                    throw new Error((row.name || row.id) + " — " + err.message
                        + (pending ? " Use Add Change to edit this new rule." : ""));
                }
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
            const saved = M.customStatuses();
            const storedIds = new Set(saved.map(row => row.id));
            if (saved.length !== rows.length || rows.some(row => !storedIds.has(row.id))) {
                throw new Error("Foundry did not return the full saved list. Check the status IDs and save again.");
            }
            M.syncAdditionalEffects(saved);
            await M.refreshStatusHUD();
            const unavailable = saved.filter(row => !M.statusAvailable(row.id)).map(row => row.id);
            if (!this.enabled && rows.length) ui.notifications.warn("Statuses saved. Enable custom statuses to show them on the HUD.");
            else if (unavailable.length) {
                ui.notifications.warn("Saved, but these IDs are unavailable on the HUD: " + unavailable.join(", "));
            } else ui.notifications.info("Statuses saved. Reapply existing effects to use edited rules.");
            this._mldDirty = false;
        } catch (error) {
            ui.notifications.error(error.message);
            return;
        } finally {
            this._mldSaving = false;
        }
        await this.close();
    }

    static async addEffect() {
        const content = await foundry.applications.handlebars.renderTemplate(
            "modules/monks-little-details/templates/add-effect.hbs", {}
        );
        const draft = await foundry.applications.api.DialogV2.prompt({
            window: { title: "New status" }, position: { width: 520 }, content, rejectClose: false,
            render: (_event, dialog) => bindEffectKeys(dialog.element),
            ok: {
                label: "Add status", icon: "fa-solid fa-plus",
                callback: (event, button) => {
                    const field = key => button.form.querySelector('[name="' + key + '"]')?.value?.trim() || "";
                    const name = field("name");
                    const generated = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
                    const requested = field("id");
                    let id = requested || generated || "mld-" + foundry.utils.randomID(10);
                    if (!requested) {
                        const taken = key => !validId(key) || this.effects.some(row => row.id === key)
                            || M.statusConfig(key) || (game.system.id === "dnd5e" && BASIC_CONDITIONS.has(key));
                        if (taken(id)) {
                            const base = "mld-" + id;
                            id = base;
                            for (let n = 2; taken(id); n++) id = base + "-" + n;
                        }
                    }
                    const first = readEffectKey(button.form.querySelector("[data-mld-key]"));
                    return { id, name, img: field("img") || FALLBACK_ICON, description: field("description"),
                        changes: first.key ? [first] : [] };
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
        this._mldDirty = true;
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
        this._mldDirty = true;
        this.pendingRules?.delete(id);
        this.expanded?.delete(id);
        this.render({ force: true });
    }

    static addChange(event, target) {
        const item = (target ?? event.target).closest("li.effect");
        this._update();
        const row = this.effects.find(entry => entry.id === item.dataset.effectId);
        if (!row) return;
        this._mldDirty = true;
        const rule = this.pendingRules.get(row.id) ?? { key: "", type: "custom", value: "1" };
        this.pendingRules.delete(row.id);
        (row.changes ??= []).push(rule);
        this.expanded.add(row.id);
        this.render({ force: true });
    }

    static removeChange(event, target) {
        const button = target ?? event.target.closest("[data-index]");
        const id = button.closest("li.effect").dataset.effectId;
        this._update();
        this._mldDirty = true;
        this.effects.find(row => row.id === id)?.changes?.splice(Number(button.dataset.index), 1);
        this.render({ force: true });
    }

    static clearExtras() {
        this._update();
        this._mldDirty = true;
        this.extras.clear();
        this.render({ force: true });
    }
}
