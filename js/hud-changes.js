import { MonksLittleDetails, i18n, log, setting, patchFunc } from "../monks-little-details.js";

export class HUDChanges {
    static init() {
        if (game.settings.get("monks-little-details", "alter-hud")) {
            Hooks.on("renderTokenHUD", (app, html, data, options) => {
                HUDChanges.alterHUD.call(app, html);
            });

            patchFunc("foundry.applications.hud.TokenHUD.prototype._getStatusEffectChoices", function (wrapped, ...args) {
                let statuses = wrapped(...args);
                if (setting('sort-statuses') != 'none') {
                    const sortedKeys = Object.keys(statuses).sort(function (a, b) {
                        const aEffect = statuses[a];
                        const bEffect = statuses[b];

                        const aName = i18n(aEffect.title || aEffect.name || aEffect.label || aEffect.id || a);
                        const bName = i18n(bEffect.title || bEffect.name || bEffect.label || bEffect.id || b);

                        const aid = aName || aEffect.id || a;
                        const bid = bName || bEffect.id || b;

                        return String(aid).localeCompare(String(bid), game.i18n.lang);
                    });

                    statuses = Object.fromEntries(
                        sortedKeys.map(key => [key, statuses[key]])
                    );
                }

                return statuses;
            });
        }
    }

    static ready() {
        if (setting('sort-by-columns'))
            game.settings.settings.get("monks-little-details.sort-statuses").default = 'columns';
    }

    static async alterHUD(html) {
        if (MonksLittleDetails.canDo("alter-hud") && setting("alter-hud")) {
            $('#token-hud').addClass('monks-little-details').toggleClass('highlight-image', setting('alter-hud-colour'));
            const panel = $('.col.right .status-effects', html);
            if (!panel.length) return;
            for (let img of panel.children('img').add(panel.find('.effect-control > img'))) {
                if ($(img).parent().hasClass('effect-container') || $(img).next().hasClass('effect-name')) continue;
                let src = $(img).attr('src');
                if (src == '') {
                    $(img).css({ 'visibility': 'hidden' });
                } else {
                    let statusId = $(img).attr('data-status-id') || $(img).attr('data-condition') || $(img).parent().attr('data-status-id');
                    let title = $(img).attr('data-tooltip') || $(img).attr('title') || $(img).parent().attr('data-tooltip-text');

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
                        $('<div>').addClass('effect-container').insertAfter(img).append(img).append($('<div>').addClass('effect-name').text(title ?? ""));
                    }
                }
            };

            if (game.system.id !== 'pf2e' && setting("clear-all") && !panel.find(".clear-all").length) {
                $('.col.right .status-effects', html).append(
                    $('<div>').addClass('clear-all').html(`<i class="fas fa-times-circle"></i> ${i18n("MonksLittleDetails.ClearAll")}`).on("click", HUDChanges.clearAll.bind(this))
                );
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
                                base.key === change.key && base.mode === change.mode && String(base.value) === String(change.value))))) {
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
