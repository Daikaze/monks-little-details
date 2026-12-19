import { basicOrSelected, changeType } from "./status-rules.js";
import { MonksLittleDetails, i18n, setting, patchFunc } from "../monks-little-details.js";

export class HUDChanges {
    static init() {
        const alter = setting("alter-hud");
        if (alter) {
            Hooks.on("renderTokenHUD", (app, html) => HUDChanges.alterHUD.call(app, html));
        }

        // Restrict only the choices offered by the HUD. Other modules and automation still
        // use the complete system registry and the original actor effects.
        patchFunc("foundry.applications.hud.TokenHUD.prototype._getStatusEffectChoices", function (wrapped, ...args) {
            if (game.system.id === "dnd5e") MonksLittleDetails.restoreStatusDefinitions();
            const statuses = wrapped(...args);
            return HUDChanges.statusChoices(statuses, alter, this.object);
        });
    }

    static statusChoices(statuses, alter = true, token) {
        if (!statuses) return statuses;
        const filter = game.system.id === "dnd5e" && setting("basic-conditions");
        const sort = alter && setting("sort-statuses") !== "none";
        const selected = filter ? new Set(setting("hud-extras") || []) : null;
        const owned = game.system.id === "dnd5e" ? MonksLittleDetails._addedStatuses : new Map();
        if (!filter && !sort && !owned.size) return statuses;
        const entries = [];
        const represented = new Set();
        const keys = new Set();
        for (const [key, status] of Object.entries(statuses)) {
            if (!status || typeof status !== "object") continue;
            const id = status.id || key;
            if (filter && !basicOrSelected(id, selected, owned)) continue;
            if (owned.has(id)) {
                if (!MonksLittleDetails.ownsStatus(id)) {
                    if (filter && !selected.has(id)) continue;
                } else {
                    if (represented.has(id)) continue;
                    const definition = owned.get(id);
                    entries.push([key, { ...status, id, src: definition.img, title: definition.name }]);
                    keys.add(key);
                    represented.add(id);
                    continue;
                }
            }
            entries.push([key, status]);
            keys.add(key);
            represented.add(id);
        }
        // The native list may be cached, or indexed by image. A custom status is identified
        // by its ID even if several statuses use the same icon. Preserve native state when present.
        for (const [id, effect] of owned) {
            if (represented.has(id) || !MonksLittleDetails.ownsStatus(id)) continue;
            const config = MonksLittleDetails.statusConfig(id);
            if (config.hud === false || (config.hud?.actorTypes && !config.hud.actorTypes.includes(token?.actor?.type))) continue;
            const actor = token?.actor;
            const applied = actor?.effects?.find?.(entry => !entry.disabled && entry.statuses?.has(id));
            const isActive = !!(actor?.statuses?.has(id) ?? applied);
            const isOverlay = !!applied?.flags?.core?.overlay;
            let key = id;
            while (keys.has(key)) key = "mld-" + key;
            keys.add(key);
            entries.push([key, {
                id, _id: applied?.id ?? config._id, title: effect.name, src: effect.img,
                order: config.order ?? Infinity, isActive, isOverlay,
                cssClass: [isActive && "active", isOverlay && "overlay"].filter(Boolean).join(" ")
            }]);
        }
        if (sort) {
            const label = ([key, status]) => String(i18n(status.title || status.name || status.label || status.id || key));
            entries.sort((a, b) => label(a).localeCompare(label(b), game.i18n.lang));
        }
        return Object.fromEntries(entries);
    }

    static gridSize(count, availableWidth, clearAll) {
        const width = Math.max(1, availableWidth - 48);
        const limit = count <= 15 ? 3 : 4;
        const columns = Math.max(1, Math.min(count, limit, Math.floor(width / 154)));
        const rows = Math.max(1, Math.ceil(count / columns)) + Number(clearAll);
        return { columns, rows };
    }

    static ready() {
        if (setting('sort-by-columns'))
            game.settings.settings.get("monks-little-details.sort-statuses").default = 'columns';
    }

    // A replacement HUD can discard the wrapped choices, for example when it caches
    // them before ready. Fill only missing module-owned controls, never system effects.
    static fillMissingControls(app, panel) {
        // Some HUDs reuse a panel for a different token or a newly saved status list.
        for (const old of panel.querySelectorAll('img[data-mld-fallback="true"]')) {
            (old.closest(".effect-container") ?? old).remove();
        }
        const token = app.object;
        const actor = token?.actor;
        if (!actor?.isOwner || !MonksLittleDetails._addedStatuses.size || !setting("add-extra-statuses")) return;
        MonksLittleDetails.restoreStatusDefinitions();
        const present = new Set(Array.from(panel.querySelectorAll("[data-status-id], [data-condition]"),
            el => el.dataset.statusId || el.dataset.condition));
        const needed = HUDChanges.statusChoices({}, true, token);
        for (const choice of Object.values(needed)) {
            if (present.has(choice.id)) continue;
            const img = document.createElement("img");
            img.className = "effect-control " + choice.cssClass;
            img.src = choice.src;
            img.alt = choice.title;
            img.dataset.statusId = choice.id;
            img.dataset.mldFallback = "true";
            img.draggable = false;
            const toggle = async event => {
                event.preventDefault();
                event.stopPropagation();
                if (img.dataset.busy || !actor.isOwner || app.object !== token
                    || !MonksLittleDetails.ownsStatus(choice.id)) return;
                img.dataset.busy = "true";
                try {
                    await actor.toggleStatusEffect(choice.id, { overlay: event.type === "contextmenu" });
                    await MonksLittleDetails.refreshStatusHUD();
                } catch (error) {
                    console.warn("monks-little-details | Could not toggle status", choice.id, error);
                    ui.notifications.warn("Could not toggle status " + choice.id);
                } finally { delete img.dataset.busy; }
            };
            img.addEventListener("click", toggle);
            img.addEventListener("contextmenu", toggle);
            panel.append(img);
            present.add(choice.id);
        }
    }

    static async alterHUD(html) {
        if (MonksLittleDetails.canDo("alter-hud") && setting("alter-hud")) {
            $(html).closest('#token-hud').add($('#token-hud')).addClass('monks-little-details').toggleClass('highlight-image', setting('alter-hud-colour'));
            const panel = $('.col.right .status-effects', html);
            if (!panel.length) return;
            if (game.system.id === "dnd5e") HUDChanges.fillMissingControls(this, panel.get(0));
            for (let img of panel.children('img').add(panel.find('.effect-control > img'))) {
                if ($(img).parent().hasClass('effect-container') || $(img).next().hasClass('effect-name')) continue;
                let src = $(img).attr('src');
                if (src == '') {
                    $(img).css({ 'visibility': 'hidden' });
                } else {
                    let statusId = $(img).attr('data-status-id') || $(img).attr('data-condition') || $(img).parent().attr('data-status-id');
                    let title = $(img).attr('data-tooltip-text') || $(img).attr('data-tooltip') || $(img).attr('title')
                        || $(img).parent().attr('data-tooltip-text') || $(img).parent().attr('data-tooltip') || statusId;

                    const condition = MonksLittleDetails.statusConfig(statusId);
                    if (condition)
                        title = i18n(condition.name || condition.label || title || statusId);

                    $(img).removeAttr('data-tooltip-text');

                    if (game.system.id == "pf2e") {
                        $('<div>')
                            .addClass('effect-name')
                            .text(title ?? "")
                            .insertAfter(img);
                    } else {
                        const button = $(img).parent().hasClass("effect-control");
                        const row = $('<span>').addClass('effect-container').toggleClass('mld-with-button', button);
                        row.insertAfter(img).append(img).append($('<span>').addClass('effect-name').text(title ?? ""));
                    }
                }
            };

            const showClear = game.system.id !== "pf2e" && setting("clear-all");
            if (!showClear) panel.children(".clear-all").remove();
            else if (!panel.children(".clear-all").length) {
                const clear = $(document.createElement("button")).attr("type", "button").addClass('clear-all')
                    .append($('<i>').addClass('fas fa-times-circle'))
                    .append(document.createTextNode(" " + i18n("MonksLittleDetails.ClearAll")))
                    .on("click", HUDChanges.clearAll.bind(this));
                panel.append(clear);
            }

            if (game.system.id === "dnd5e") {
                const count = panel.children().not(".clear-all, [hidden]").length;
                const size = HUDChanges.gridSize(count, window.innerWidth || 1024, showClear);
                const el = panel.get(0);
                el.classList.add("mld-status-grid");
                el.style.setProperty("--mld-columns", String(size.columns));
                el.style.setProperty("--mld-rows", String(size.rows));
                el.style.setProperty("--mld-flow", setting("sort-statuses") === "columns" ? "column" : "row");
                return;
            }

            const rows = Math.max(Math.ceil(panel.children().not(".clear-all").length / 4), 1);
            if (setting('sort-statuses') == 'columns') {
                const percent = rows === 1 ? 100 : (100 / rows) - ((100 / (rows - 1)) * 0.09);
                panel.css({ 'grid-template-rows': `repeat(${rows}, ${percent}%)`, 'grid-auto-flow': 'column' });
            } else panel.css({ 'grid-template-rows': '', 'grid-auto-flow': '' });
            panel.get(0).style.setProperty('--effect-padding', Math.max(0, 6 + 4 * (rows - 10)) + 'px');
        }
    }

    static async clearAll(e) {
        e.preventDefault();
        e.stopPropagation();
        const actor = this.object?.actor;
        if (!actor || !actor.isOwner || this._mldClearing) return;
        this._mldClearing = true;
        const skipped = [];
        try {
            let statuses = this._getStatusEffectChoices();
            if (game.system.id === "dnd5e" && MonksLittleDetails._addedStatuses.size && game.settings) {
                statuses = HUDChanges.statusChoices(statuses, false, this.object);
            }
            for (const status of Object.values(statuses)) {
                if (!status.isActive || !status.id) continue;
                try {
                    const config = MonksLittleDetails.statusConfig(status.id);
                    if (game.system.id === "dnd5e") {
                        const effects = actor.effects.filter(effect => effect.statuses?.has(status.id));
                        // Preserve item/spell-granted effects and effects combining multiple statuses.
                        if (effects.length !== 1 || effects.some(effect => effect.disabled || effect.statuses.size !== 1 || effect.transfer ||
                            (effect.origin && effect.origin !== actor.uuid) ||
                            (effect.changes ?? []).some(change => !(config?.changes ?? []).some(base =>
                                base.key === change.key && (base.type ?? changeType(base)) === (change.type ?? changeType(change))
                                    && String(base.value) === String(change.value))))) {
                            skipped.push(status.id);
                            continue;
                        }
                    }
                    if (typeof actor.toggleStatusEffect === "function" && config) {
                        await actor.toggleStatusEffect(status.id, { active: false });
                    } else if (typeof this.object.toggleEffect === "function" && game.system.id !== "dnd5e") {
                        await this.object.toggleEffect({ id: status.id, icon: status.src }, { active: false });
                    } else skipped.push(status.id);
                } catch (err) {
                    console.warn("monks-little-details | Could not clear status:", status.id, err);
                    skipped.push(status.id);
                }
            }
        } finally {
            this._mldClearing = false;
        }
        if (skipped.length) ui.notifications.warn("Some linked or complex statuses were preserved: " + skipped.join(", "));
    }
}
