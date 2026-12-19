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
            const statuses = wrapped(...args);
            return HUDChanges.statusChoices(statuses, alter);
        });
    }

    static statusChoices(statuses, alter = true) {
        const filter = game.system.id === "dnd5e" && setting("basic-conditions");
        const sort = alter && setting("sort-statuses") !== "none";
        if (!statuses || (!filter && !sort)) return statuses;
        let entries = Object.entries(statuses);
        if (filter) {
            const selected = new Set(setting("hud-extras") || []);
            entries = entries.filter(([key, status]) => {
                const id = status.id || key;
                const own = MonksLittleDetails._addedStatuses;
                return basicOrSelected(id, selected, own) && (!own.has(id) || own.get(id) === MonksLittleDetails.statusConfig(id));
            });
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

    static async alterHUD(html) {
        if (MonksLittleDetails.canDo("alter-hud") && setting("alter-hud")) {
            $(html).closest('#token-hud').add($('#token-hud')).addClass('monks-little-details').toggleClass('highlight-image', setting('alter-hud-colour'));
            const panel = $('.col.right .status-effects', html);
            if (!panel.length) return;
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
            const statuses = this._getStatusEffectChoices();
            for (const status of Object.values(statuses)) {
                if (!status.isActive || !status.id) continue;
                try {
                    const config = MonksLittleDetails.statusConfig(status.id);
                    if (game.system.id === "dnd5e") {
                        const effects = actor.effects.filter(effect => effect.statuses?.has(status.id));
                        // Preserve item/spell-granted effects and effects combining multiple statuses.
                        if (!effects.some(effect => !effect.disabled) || effects.some(effect => effect.statuses.size !== 1 || effect.transfer ||
                            (effect.origin && effect.origin !== actor.uuid) ||
                            (effect.changes ?? []).some(change => !(config?.changes ?? []).some(base =>
                                base.key === change.key && changeType(base) === changeType(change)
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
