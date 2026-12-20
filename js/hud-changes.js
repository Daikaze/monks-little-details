import { basicOrSelected, changeType } from "./status-rules.js";
import { MonksLittleDetails, i18n, setting, patchFunc } from "../monks-little-details.js";

export class HUDChanges {
    static init() {
        const alter = setting("alter-hud");
        if (alter || game.system.id === "dnd5e") {
            Hooks.on("renderTokenHUD", (app, html) => HUDChanges.renderPanel(app, html));
            Hooks.on("closeTokenHUD", app => {
                HUDChanges.panels.get(app)?.cleanup();
                HUDChanges.panels.delete(app);
            });
        }

        // Restrict only the choices offered by the HUD. Other modules and automation still
        // use the complete system registry and the original actor effects.
        patchFunc("foundry.applications.hud.TokenHUD.prototype._getStatusEffectChoices", function (wrapped, ...args) {
            if (game.system.id === "dnd5e") MonksLittleDetails.restoreStatusDefinitions();
            const statuses = wrapped(...args);
            return HUDChanges.statusChoices(statuses, alter, HUDChanges.tokenFor(this));
        });
    }

    static tokenFor(app) {
        const token = app.object;
        return token?.actor ? token : { actor: app.actor ?? token?.document?.actor };
    }

    static statusChoices(statuses, alter = true, token) {
        if (!statuses) return statuses;
        const filter = game.system.id === "dnd5e" && setting("basic-conditions");
        const sort = alter && setting("sort-statuses") !== "none";
        const selected = game.system.id === "dnd5e" ? new Set(setting("hud-extras") || []) : new Set();
        const owned = game.system.id === "dnd5e" ? MonksLittleDetails._addedStatuses : new Map();
        if (!filter && !sort && !owned.size && !selected.size) return statuses;
        const entries = [];
        const represented = new Set();
        const keys = new Set();
        for (const [key, status] of Object.entries(statuses)) {
            if (!status || typeof status !== "object") continue;
            const id = status.id || key;
            if (filter && !basicOrSelected(id, selected, owned)) continue;
            if (selected.has(id) || owned.has(id)) {
                const visibility = MonksLittleDetails.statusConfig(id)?.hud;
                if (visibility === false || (visibility?.actorTypes && !visibility.actorTypes.includes(token?.actor?.type))) continue;
            }
            if (owned.has(id)) {
                if (!MonksLittleDetails.statusAvailable(id)) {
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
        // Also include explicitly checked system entries when the native list is stale.
        // Never bypass an actor type restriction or a hidden system definition.
        for (const id of new Set([...owned.keys(), ...selected])) {
            if (represented.has(id)) continue;
            const config = MonksLittleDetails.statusConfig(id);
            if (!config || config.hud === false || (config.hud?.actorTypes && !config.hud.actorTypes.includes(token?.actor?.type))) continue;
            const custom = MonksLittleDetails.statusAvailable(id);
            if (!custom && !selected.has(id)) continue;
            const effect = custom ? owned.get(id) : config;
            const src = effect.img || effect.icon;
            if (!src) continue;
            const actor = token?.actor;
            const applied = actor?.effects?.find?.(entry => !entry.disabled && entry.statuses?.has(id));
            const isActive = !!(actor?.statuses?.has(id) ?? applied);
            const isOverlay = !!applied?.flags?.core?.overlay;
            let key = id;
            while (keys.has(key)) key = "mld-" + key;
            keys.add(key);
            entries.push([key, {
                id, _id: applied?.id ?? config._id, title: i18n(effect.name || effect.label || id), src,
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

    // A replacement HUD can build its palette after renderTokenHUD. Check again
    // after other render handlers and when opening the palette, without polling.
    static panels = new WeakMap();

    static renderPanel(app, html) {
        const root = html?.jquery ? html[0] : html;
        if (!root || game.system.id !== "dnd5e") return HUDChanges.alterHUD.call(app, html);
        const previous = HUDChanges.panels.get(app);
        previous?.cleanup();
        const win = root.ownerDocument?.defaultView;
        let frame;
        const check = () => {
            if (!win?.requestAnimationFrame || frame != null) return;
            frame = win.requestAnimationFrame(() => {
                frame = null;
                if (!root.isConnected || app.rendered === false) return;
                const panel = root.querySelector(".status-effects");
                if (!panel) return;
                const missing = HUDChanges.missingChoices(app, panel);
                if (missing.length) HUDChanges.alterHUD.call(app, root, missing);
            });
        };
        const open = event => {
            if (!event.target.closest?.(".status-effects")) check();
        };
        root.addEventListener("click", open, true);
        HUDChanges.panels.set(app, { cleanup() {
            root.removeEventListener("click", open, true);
            if (frame != null) win.cancelAnimationFrame(frame);
        } });
        check();
        return HUDChanges.alterHUD.call(app, root);
    }

    static missingChoices(app, panel) {
        const token = HUDChanges.tokenFor(app);
        if (!token.actor?.isOwner) return [];
        MonksLittleDetails.restoreStatusDefinitions();
        const present = new Set();
        for (const el of panel.querySelectorAll("[data-status-id], [data-condition]")) {
            if (el.hidden || el.style.display === "none" || el.closest(".effect-container[hidden]")) continue;
            present.add(el.dataset.statusId || el.dataset.condition);
        }
        return Object.values(HUDChanges.statusChoices({}, true, token)).filter(choice => !present.has(choice.id));
    }

    static fillMissingControls(app, panel, missing) {
        // A full render may reuse the same panel for a different token.
        if (!missing) {
            for (const old of panel.querySelectorAll('img[data-mld-fallback="true"]')) {
                (old.closest(".effect-container") ?? old).remove();
            }
            missing = HUDChanges.missingChoices(app, panel);
        }
        const token = app.object;
        const actor = HUDChanges.tokenFor(app).actor;
        for (const choice of missing) {
            const img = panel.ownerDocument.createElement("img");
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
                    || HUDChanges.tokenFor(app).actor !== actor) return;
                MonksLittleDetails.restoreStatusDefinitions();
                if (!Object.values(HUDChanges.statusChoices({}, false, { actor })).some(row => row.id === choice.id)) return;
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
        }
        return missing.length;
    }

    static previousTips = new WeakMap();

    static applyDescriptions(panel) {
        const descriptions = new Map();
        if (MonksLittleDetails._addedStatuses.size) {
            for (const row of MonksLittleDetails.customStatuses()) {
                if (row.description && MonksLittleDetails.statusAvailable(row.id))
                    descriptions.set(row.id, row.name + " — " + row.description);
            }
        }
        // Keep the grid label short. The Foundry text tooltip never renders user HTML.
        for (const el of panel.querySelectorAll("[data-status-id], [data-condition]")) {
            const text = descriptions.get(el.dataset.statusId || el.dataset.condition);
            if (text) {
                if (!this.previousTips.has(el)) this.previousTips.set(el, el.getAttribute("data-tooltip-text"));
                el.dataset.tooltipText = text;
            } else if (this.previousTips.has(el)) {
                const previous = this.previousTips.get(el);
                if (previous == null) delete el.dataset.tooltipText;
                else el.dataset.tooltipText = previous;
                this.previousTips.delete(el);
            }
        }
    }

    static async alterHUD(html, missing) {
        const panel = $('.status-effects', html).first();
        if (!panel.length) return;
        const added = game.system.id === "dnd5e" && HUDChanges.fillMissingControls(this, panel.get(0), missing);
        const alter = MonksLittleDetails.canDo("alter-hud") && setting("alter-hud");
        if (!alter && game.system.id === "dnd5e") HUDChanges.applyDescriptions(panel.get(0));
        if (alter) {
            $(html).closest('#token-hud').add($('#token-hud')).addClass('monks-little-details').toggleClass('highlight-image', setting('alter-hud-colour'));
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
                HUDChanges.applyDescriptions(panel.get(0));
                if (added && setting("sort-statuses") !== "none") {
                    const controls = panel.children(".effect-container, .effect-control").get();
                    const label = el => el.querySelector(".effect-name")?.textContent || el.textContent;
                    controls.sort((a, b) => label(a).localeCompare(label(b), game.i18n.lang));
                    panel.get(0).append(...controls);
                }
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
        const actor = HUDChanges.tokenFor(this).actor;
        if (!actor || !actor.isOwner || this._mldClearing) return;
        this._mldClearing = true;
        const skipped = [];
        try {
            let statuses = this._getStatusEffectChoices();
            if (game.system.id === "dnd5e" && game.settings && (MonksLittleDetails._addedStatuses.size || setting("hud-extras")?.length)) {
                statuses = HUDChanges.statusChoices(statuses, false, { actor });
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
