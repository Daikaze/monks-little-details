import { registerSettings, LEGACY_STATUSES } from "./settings.js";
import { activeStatus, userStatuses } from "./js/status-rules.js";
import { MMCQ } from "./quantize.js";
import { UpdateImages } from "./apps/update-images.js";
import { HUDChanges } from "./js/hud-changes.js";
import { MonksCompendium } from "./apps/compendium.js";
import { WithMLDMacroConfig } from "./apps/macro-config.js";
import { ModuleWarning } from "./apps/module-warning.js";

export let debugEnabled = 0;

export let debug = (...args) => {
    if (debugEnabled > 1) console.log("DEBUG: monks-little-details | ", ...args);
};
export let log = (...args) => console.log("monks-little-details | ", ...args);
export let warn = (...args) => {
    if (debugEnabled > 0) console.warn("WARN: monks-little-details | ", ...args);
};
export let error = (...args) => console.error("monks-little-details | ", ...args);

export const setDebugLevel = (debugText) => {
    debugEnabled = { none: 0, warn: 1, debug: 2, all: 3 }[debugText] || 0;
    // 0 = none, warnings = 1, debug = 2, all = 3
    if (debugEnabled >= 3)
        CONFIG.debug.hooks = true;
};

export let i18n = key => {
    return game.i18n.localize(key);
};
export let setting = key => {
    return game.settings.get("monks-little-details", key);
};

export let patchFunc = (prop, func, type = "WRAPPER") => {
    const parts = prop.split(".");
    const key = parts.pop();
    const owner = parts.reduce((value, part) => value?.[part], globalThis);
    if (!owner || typeof owner[key] !== "function") {
        console.warn("monks-little-details | Skipping unavailable API:", prop);
        return false;
    }
    try {
        if (game.modules.get("lib-wrapper")?.active) {
            // Do not bypass lib-wrapper's conflict handling.
            libWrapper.register("monks-little-details", prop, func, type);
        } else {
            const original = owner[key];
            owner[key] = function (...args) {
                return type === "OVERRIDE" ? func.apply(this, args) : func.call(this, original.bind(this), ...args);
            };
        }
        return true;
    } catch (e) {
        console.warn("monks-little-details | Could not install wrapper:", prop, e);
        return false;
    }
}

export class MonksLittleDetails {
    static tokenHUDimages = {};
    static movingToken = false;
    static _addedStatuses = new Map();

    static normalizeAdditionalEffects(effects) {
        const unique = new Map();
        for (const effect of Array.isArray(effects) ? effects : []) {
            const id = typeof effect?.id === "string" ? effect.id.trim() : "";
            const name = typeof effect?.name === "string" ? effect.name.trim() : "";
            if (!id || !name || Object.hasOwn(Object.prototype, id) || unique.has(id)) continue;
            unique.set(id, { ...effect, id, name });
        }
        return [...unique.values()];
    }

    static statusConfig(id) {
        const registry = CONFIG.statusEffects;
        if (!id || !registry) return;
        if (Array.isArray(registry)) return registry.find(effect => effect?.id === id);
        return Object.hasOwn(registry, id) ? registry[id] : undefined;
    }

    static customStatuses(rows = setting("additional-effects")) {
        const entries = game.system.id === "dnd5e" ? userStatuses(rows, LEGACY_STATUSES) : rows;
        return this.normalizeAdditionalEffects(entries);
    }

    static ownsStatus(id, entry = this.statusConfig(id)) {
        return !!entry && (this._addedStatuses.get(id) === entry
            || entry.flags?.["monks-little-details"]?.statusId === id);
    }

    static matchesStatus(row, entry = this.statusConfig(row.id)) {
        // Some registries rebuild entries without module flags. An equivalent
        // definition can be displayed read-only without claiming ownership of it.
        if (!entry || entry.name !== row.name || entry.img !== row.img) return false;
        return JSON.stringify(entry.changes ?? []) === JSON.stringify(row.changes ?? [])
            && JSON.stringify(entry.duration ?? null) === JSON.stringify(row.duration ?? null);
    }

    static statusAvailable(id) {
        const definition = this._addedStatuses.get(id);
        return !!definition && (this.ownsStatus(id) || this.matchesStatus(definition));
    }

    static refreshStatusHUD() {
        if (!game.ready) return;
        this._hudPending = true;
        if (this._hudRefresh) return this._hudRefresh;
        // Merge same-tick changes. If another setting changes during an asynchronous
        // render, the open HUD still needs one final render with the latest list.
        this._hudRefresh = Promise.resolve().then(async () => {
            while (this._hudPending) {
                this._hudPending = false;
                const canvas = globalThis.canvas;
                if (!canvas || canvas.ready === false) return;
                const hud = canvas.tokens?.hud ?? canvas.hud?.token;
                if (hud?.rendered && hud.object) await hud.render({ force: false });
            }
        }).catch(error => console.warn("monks-little-details | HUD refresh failed", error))
          .finally(() => { this._hudRefresh = null; });
        return this._hudRefresh;
    }

    static registerStatus(row) {
        const registry = CONFIG.statusEffects;
        const id = row.id;
        const current = this.statusConfig(id);
        if (!registry) return false;
        const effect = activeStatus(row);
        if (current && !this.ownsStatus(id, current)) {
            if (!this.matchesStatus(effect, current)) return false;
        } else if (Array.isArray(registry)) {
            const index = registry.findIndex(item => item?.id === id);
            if (index >= 0) registry.splice(index, 1, effect);
            else registry.push(effect);
        } else registry[id] = effect;
        this._addedStatuses.set(id, effect);
        return true;
    }

    static syncAdditionalEffects(effects = setting("additional-effects"), { refresh = true } = {}) {
        const registry = CONFIG.statusEffects;
        if (!registry) return;
        const wanted = this.canDo("add-extra-statuses") && setting("add-extra-statuses")
            ? this.customStatuses(effects) : [];
        const registered = new Set();
        for (const row of wanted) {
            try {
                if (this.registerStatus(row)) registered.add(row.id);
            } catch (error) {
                console.warn("monks-little-details | Invalid custom status", row.id, error);
            }
        }
        // Only remove definitions that still belong to this module, including copied definitions.
        for (const [id] of this._addedStatuses) {
            if (registered.has(id)) continue;
            if (this.ownsStatus(id)) {
                if (Array.isArray(registry)) {
                    const index = registry.findIndex(item => item?.id === id);
                    if (index >= 0) registry.splice(index, 1);
                } else delete registry[id];
            }
            this._addedStatuses.delete(id);
        }
        // The onChange payload can arrive before get() reflects that change. Track
        // the observed store separately so an in-flight render cannot roll it back.
        this._statusSnapshot = this.statusSnapshot();
        this._expectedStatusIds = wanted.map(row => row.id);
        if (refresh) this.refreshStatusHUD();
        return registered;
    }

    static statusSnapshot() {
        return setting("add-extra-statuses") ? JSON.stringify(setting("additional-effects")) : null;
    }

    static restoreStatusDefinitions() {
        // A ready hook or a settings change may have run before the registry existed.
        // On HUD open, reconcile with the same world data as Edit Effects. Never start a
        // new render from inside a render, and never write settings from the HUD.
        if (game.ready && (this.statusSnapshot() !== this._statusSnapshot ||
            this._expectedStatusIds?.some(id => !this._addedStatuses.has(id)
                && (!this.statusConfig(id) || this.ownsStatus(id))))) {
            this.syncAdditionalEffects(setting("additional-effects"), { refresh: false });
        }
        if (!setting("add-extra-statuses")) return;
        for (const [id, effect] of this._addedStatuses) {
            if (this.statusConfig(id)) continue;
            try { this.registerStatus(effect); }
            catch (error) { console.warn("monks-little-details | Cannot restore status", id, error); }
        }
    }

    static getImagePath(document) {
        if (!document) return undefined;
        if (CONFIG.Scene?.documentClass && document instanceof CONFIG.Scene.documentClass) return document.levels?.sorted?.[0]?.background?.src;
        return document.src || document.img || document.background?.src || document.texture?.src;
    }

    static canDo(setting) {
        //needs to not be on the reject list, and if there is an only list, it needs to be on it.
        if (MonksLittleDetails._rejectlist[setting] != undefined && MonksLittleDetails._rejectlist[setting].includes(game.system.id))
            return false;
        if (MonksLittleDetails._onlylist[setting] != undefined && !MonksLittleDetails._onlylist[setting].includes(game.system.id))
            return false;
        return true;
    };

    static init() {
        if (game.MonksLittleDetails == undefined)
            game.MonksLittleDetails = MonksLittleDetails;

        try {
            Object.defineProperty(foundry.documents.User.prototype, "isTheGM", {
                get: function isTheGM() {
                    return this == (game.users.find(u => u.hasRole("GAMEMASTER") && u.active) || game.users.find(u => u.hasRole("ASSISTANT") && u.active));
                }
            });
        } catch { }

        MonksLittleDetails._rejectlist = {
            "add-extra-statuses": [],
            "alter-hud": ["sfrpg"]
        }
        MonksLittleDetails._onlylist = {
            "sort-by-columns": ["dnd5e"],
            "show-combat-cr": ["dnd5e", "pf2e"]
        }

        registerSettings();
        MonksLittleDetails.registerHotKeys();

        if (setting("compendium-additional"))
            MonksCompendium.init();

        if (setting("reposition-collapse"))
            $('body').addClass("reposition-collapse");

        if (CONFIG.controlIcons && MonksLittleDetails.canDo("change-invisible-image") && setting("change-invisible-image"))
            CONFIG.controlIcons.visibility = "modules/monks-little-details/icons/invisible.svg";

        /*if (setting('context-view-artwork')) {
            let oldContextMenuOptions = Compendium.prototype._getContextMenuOptions;
            Compendium.prototype._contextMenu = function (html) {

                let compendium = this;
                new foundry.applications.ux.ContextMenu(html, ".directory-item", [
                    {
                        name: "View Scene Artwork",
                        icon: '<i class="fas fa-image fa-fw"></i>',
                        condition: li => compendium.entity == 'Scene',
                        callback: li => {
                            let entryId = li.attr('data-entry-id');
                            this.getEntity(entryId).then(entry => {
                                let img = entry.img;
                                if (VideoHelper.hasVideoExtension(img))
                                    ImageHelper.createThumbnail(img, { width: entry.width, height: entry.height }).then(img => {
                                        new foundry.applications.apps.ImagePopout(img.thumb, {
                                            title: entry.name,
                                            shareable: true,
                                            uuid: entry.uuid
                                        }).render(true);
                                    });
                                else {
                                    new foundry.applications.apps.ImagePopout(img, {
                                        title: entry.name,
                                        shareable: true,
                                        uuid: entry.uuid
                                    }).render(true);
                                }
                            });
                        }
                    },
                    {
                        name: "COMPENDIUM.ImportEntry",
                        icon: '<i class="fas fa-download"></i>',
                        callback: li => {
                            const entryId = li.attr('data-entry-id');
                            const entities = this.cls.collection;
                            return entities.importFromCollection(this.collection, entryId, {}, { renderSheet: true });
                        }
                    },
                    {
                        name: "COMPENDIUM.DeleteEntry",
                        icon: '<i class="fas fa-trash"></i>',
                        callback: li => {
                            let entryId = li.attr('data-entry-id');
                            this.getEntity(entryId).then(entry => {
                                return Dialog.confirm({
                                    title: `${game.i18n.localize("COMPENDIUM.DeleteEntry")} ${entry.name}`,
                                    content: game.i18n.localize("COMPENDIUM.DeleteConfirm"),
                                    yes: () => this.deleteEntity(entryId),
                                });
                            });
                        }
                    }
                ]);
            }
        }*/

        if (game.system.id === "dnd5e" || (MonksLittleDetails.canDo("alter-hud") && setting("alter-hud")))
            HUDChanges.init();

        let releaseAll = function (wrapped, ...args) {
            if (this.controlled.length) {
                let data = { tokens: this.controlled.map(t => t.document) };
                let id = window.setTimeout(() => {
                    if (id == MonksLittleDetails._selectedTokens?.id)
                        delete MonksLittleDetails._selectedTokens;
                }, 400);
                data.id = id;
                MonksLittleDetails._selectedTokens = data;
            }
            return wrapped(...args);
        }

        patchFunc("foundry.canvas.layers.TokenLayer.prototype.releaseAll", releaseAll);

        patchFunc("foundry.canvas.groups.EffectsCanvasGroup.prototype.animateDarkness", function (wrapped, ...args) {
            const start = canvas.environment?.darknessLevel;
            const result = wrapped(...args);
            if (result === false || !game.user.isGM || !setting("lighting-progress")) return result;
            const [target = 1, durationArg = 10000] = args;
            const duration = typeof durationArg === "number" ? durationArg : durationArg?.duration ?? 10000;
            if (!(duration > 0) || !Number.isFinite(start) || !Number.isFinite(target) || start === target) return result;
            MonksLittleDetails.clearDarknessProgress();
            const label = `Transitioning to ${target === 0 ? "day" : target === 1 ? "night" : `darkness ${target}`}`;
            const bar = MonksLittleDetails.darknessBar = ui.notifications.info(label, { progress: true });
            if (typeof bar?.update !== "function") return result;
            const endTime = Date.now() + duration + 1000;
            const sceneId = canvas.scene?.id;
            const timer = MonksLittleDetails.darknessTimer = setInterval(() => {
                if (MonksLittleDetails.darknessBar !== bar || canvas.scene?.id !== sceneId ||
                    !ui.notifications.has(bar) || Date.now() >= endTime) {
                    if (MonksLittleDetails.darknessBar === bar) MonksLittleDetails.clearDarknessProgress();
                    else clearInterval(timer);
                    return;
                }
                const current = canvas.environment?.darknessLevel;
                if (!Number.isFinite(current)) return MonksLittleDetails.clearDarknessProgress();
                const pct = Math.max(0, Math.min(1, (current - start) / (target - start)));
                bar.update({ pct });
                if (pct >= 0.999) MonksLittleDetails.clearDarknessProgress();
            }, 100);
            if (result?.then) {
                const complete = () => {
                    if (MonksLittleDetails.darknessBar === bar) MonksLittleDetails.clearDarknessProgress();
                };
                result.then(complete, complete);
            }
            return result;
        });

        patchFunc("foundry.canvas.placeables.Token.prototype._getDragConstrainOptions", function (wrapped, ...args) {
            let result = wrapped(...args);
            let moveKey = MonksLittleDetails.getMoveKey();

            if (result && game.user.isGM && moveKey && game.keyboard.downKeys.has(moveKey)) {
                result.ignoreWalls = true; //ignore walls when moving tokens with the m key
                result.ignoreCost = true; //ignore costs when moving tokens with the m key
            }

            return result;
        });

        // DocumentSheetV2 creates the frame asynchronously. Wait for the close button
        // and attach the action only to this frame, without editing global default options.
        patchFunc("foundry.applications.api.DocumentSheetV2.prototype._renderFrame", async function (wrapped, ...args) {
            const frame = await wrapped(...args);
            const close = frame?.querySelector?.('.window-header [data-action="close"]') ?? this.window?.close;
            if (this.document?.id && close?.parentElement && MonksLittleDetails.getImagePath(this.document)
                && !close.parentElement.querySelector('[data-mld-copy-image]')) {
                const button = document.createElement("button");
                button.type = "button";
                button.className = "header-control fa-solid fa-file-image icon";
                button.dataset.mldCopyImage = "";
                button.dataset.tooltip = "Copy image file path";
                button.setAttribute("aria-label", button.dataset.tooltip);
                button.addEventListener("click", MonksLittleDetails.onCopyImagePath.bind(this));
                close.before(button);
            }
            return frame;
        });

        /*
        patchFunc("foundry.canvas.layers.ControlsLayer.prototype.drawCursor", function (wrapped, ...args) {
            let result = wrapped(...args);
            let [user] = args;
            if (!user.hasPermission("SHOW_CURSOR")) {
                let cursor = this.cursors[user.id];
                if (cursor) cursor.visible = false;
            }
        });
        */

        if (game.settings.get("monks-little-details", "show-notify")) {
            patchFunc("foundry.applications.sidebar.tabs.ChatLog.prototype.notify", function (wrapped, ...args) {
                if (!this.rendered) return;

                let [message, { newMessage } = {}] = args;
                if (!message) return wrapped(...args);

                // Post a chat card notification if the setting is enabled and this is a new message.
                if (!newMessage || !this._shouldShowNotifications()) {
                    // Only show the pip if we are not on the chat tab
                    if (ui.sidebar.tabGroups.primary != "chat") {
                        if (setting("highlight-notify"))
                            document.querySelector('#sidebar .tabs [data-tab="chat"]')?.classList.add("highlight");
                        else
                            document.querySelector('#sidebar .tabs [data-tab="chat"] + .notification-pip')?.classList.add("active");
                    }

                    if (message.sound) game.audio.play(message.sound, { context: game.audio.interface });
                } else {
                    wrapped(...args);
                    // Still show the pip if we aren't on the chat tab, so that the user knows they have new messages
                    if (ui.sidebar.tabGroups.primary != "chat") {
                        if (setting("highlight-notify"))
                            document.querySelector('#sidebar .tabs [data-tab="chat"]')?.classList.add("highlight");
                        else
                            document.querySelector('#sidebar .tabs [data-tab="chat"] + .notification-pip')?.classList.add("active");
                    }
                }
            }, "MIXED");
        }

        patchFunc("foundry.applications.sidebar.tabs.ActorDirectory.prototype.renderPopout", function (wrapped, ...args) {
            if (setting("open-actor")) {
                if (game.user.isGM) {
                    if (MonksLittleDetails._lastActor?.sheet)
                        MonksLittleDetails._lastActor.sheet.render(true, { focus: true });
                    else
                        return wrapped(...args);
                } else {
                    if (game.user.character?.sheet)
                        game.user.character.sheet.render(true, { focus: true });
                    else
                        return wrapped(...args);
                }
            } else
                return wrapped(...args);
        }, "MIXED");

        patchFunc("foundry.applications.api.ApplicationV2.prototype.setPosition", function (wrapped, ...args) {
            let [options] = args;
            let { left } = (options || {});
            let noPosition = !this.position || !this.position.left;
            let noLeft = left == null;
            let result = wrapped(...args);
            [options] = args;
            left = (options || {}).left;
            let scale = (options || {}).scale;
            if (result && this.element && noLeft && noPosition && this.hasFrame && setting("dual-monitor") != "none") {
                const el = this.element;
                let current_scale = this.position.scale;
                let current_left = this.position.left;
                if (scale === null) scale = 1;
                scale = scale ?? current_scale ?? 1;

                const scaledWidth = this.position.width * scale;
                const tarL = ((window.innerWidth / 2) - scaledWidth) / 2 + (setting("dual-monitor") == "right" ? (window.innerWidth / 2) : 0);
                const maxL = Math.max(window.innerWidth - scaledWidth, 0);
                current_left = left = Math.clamp(tarL, 0, maxL);
                el.style.left = `${current_left}px`;

                result.left = current_left;
            }

            return result;
        });

        /*
        patchFunc("foundry.canvas.layers.ControlsLayer.prototype.handlePing", function (wrapped, ...args) {
            let [user, position, options] = args;
            if (setting("dual-monitor") != "none") {
                var offset = (window.innerWidth / 2) * (setting("dual-monitor") == "right" ? 1 : -1);
                position.x += offset;

            }
            return wrapped(...args);
        });
        */
    }

    static clearDarknessProgress() {
        clearInterval(MonksLittleDetails.darknessTimer);
        MonksLittleDetails.darknessTimer = undefined;
        MonksLittleDetails.darknessBar?.remove?.();
        MonksLittleDetails.darknessBar = undefined;
    }

    static onCopyImagePath = async function (event) {
        const src = MonksLittleDetails.getImagePath(this.document);
        if (!src) return;
        event.preventDefault();
        event.stopPropagation(); // Don't trigger other events
        if (event.detail > 1) return; // Ignore repeated clicks
        try {
            await game.clipboard.copyPlainText(src);
            ui.notifications.info("Image path copied to clipboard.");
        } catch (e) {
            ui.notifications.warn("Unable to copy the image path.");
        }
    };

    static addQuickLink(target, favorite = false) {
        let quicklinks = (game.user.getFlag("monks-little-details", "quicklinks") || []);
        let link = quicklinks.find(q => q.target == target);

        let favorites = [];
        let regular = quicklinks.filter(q => {
            if (q.favorite) favorites.push(q);
            return !q.favorite;
        });

        // if this link already exists
        //      if a favorite then do nothing, not a favorite, then sort it to the top of the list
        // if this link doesn't exist
        // check to see if there are any non-favorite spots available and push to the list.  Pop any that are greater than 25

        if (link) {
            if (!link.favorite) {
                regular = regular.filter(q => q.target !== target);
                regular.unshift(link);
            }
        } else {
            if (favorites.length < 25) {
                regular.unshift({ target: target, favorite });
                if (regular.length + favorites.length > 25)
                    regular = regular.slice(0, 25 - favorites.length);

                $(".quick-link-input-button").each(function () {
                    let input = $(this).next().val();
                    if (input == target) {
                        $("i", this).attr("class", `fa-star ${favorite ? "fa-solid" : "fa-regular"}`)
                    }
                });
            }
        }

        quicklinks = favorites.concat(regular);
        game.user.setFlag("monks-little-details", "quicklinks", quicklinks)
            .catch(e => console.warn("monks-little-details | Could not save quick link", e));

        MonksLittleDetails.buildQuickLinks(quicklinks, $('ul.quick-links-list'));
    }

    static buildQuickLinks(quicklinks, lists) {
        let favorites = [];
        let regular = quicklinks.filter(q => {
            if (q.favorite) favorites.push(q);
            return !q.favorite;
        })

        if (lists.length) {
            for (let l of lists) {
                let list = $(l);
                list.empty();
                if (quicklinks.length == 0)
                    list.append($("<li>").addClass('no-quick-links').html("No quick links yet"));
                else {
                    list.append(favorites.concat(regular).map(j => {
                        return $('<li>')
                            .addClass('quick-link-item flexrow')
                            .attr('target', j.target)
                            .append($('<div>').addClass('quick-favorite').html(`<i class="fa-star ${j.favorite ? "fa-solid" : "fa-regular"}"></i>`).click(MonksLittleDetails.toggleFavorite.bind(j, j.target)))
                            .append($('<div>').addClass('quick-title').text(j.target || "-- root --"))
                            .click(MonksLittleDetails.selectQuickLink.bind(l, j.target));
                    }));
                }
            };
        }
    }

    static toggleFavorite(target, event) {
        event.preventDefault();
        event.stopPropagation();

        let quicklinks = foundry.utils.duplicate(game.user.getFlag("monks-little-details", "quicklinks") || []);
        let link = quicklinks.find(q => q.target == target);
        if (!link) return;
        link.favorite = !link.favorite;
        game.user.setFlag("monks-little-details", "quicklinks", quicklinks);
        $(".quick-link-item").filter((_, el) => el.getAttribute("target") === target).find(".quick-favorite i").toggleClass("fa-solid", link.favorite).toggleClass("fa-regular", !link.favorite);

        $(".quick-link-input-button").each(function () {
            let target = $(this).next().val();
            if (target == link.target) {
                $("i", this).attr("class", `fa-star ${link?.favorite ? "fa-solid" : "fa-regular"}`)
            }
        });
    }

    static selectQuickLink(target, event) {
        event.preventDefault();
        event.stopPropagation();
        this.app.browse(target);
        $('.quick-links-list.open').removeClass('open');
    }

    static async ready() {
        MonksLittleDetails.syncAdditionalEffects();

        if (game.user.getFlag("monks-little-details", "sidebar-tab")) {
            let tab = game.user.getFlag("monks-little-details", "sidebar-tab");
            if (tab && ui.sidebar?.tabGroups?.primary != tab) {
                try { ui.sidebar.changeTab(tab, "primary"); }
                catch (e) { console.warn("monks-little-details | Could not restore sidebar tab:", tab, e); }
            }
        }
        if (game.user.getFlag("monks-little-details", "sidebar-expanded") !== undefined) {
            let expanded = game.user.getFlag("monks-little-details", "sidebar-expanded");
            if (expanded !== ui.sidebar?.expanded) {
                ui.sidebar?.toggleExpanded?.(expanded);
            }
        }

        for (const type of ["chat", "script"]) {
            const registration = CONFIG.Macro?.sheetClasses?.[type]?.["core.MacroConfig"];
            if (typeof registration?.cls === "function") registration.cls = WithMLDMacroConfig(registration.cls);
        }

        MonksLittleDetails.injectCSS();

        if (setting("pause-border") && game.paused && $('#board').length) {
            $("body").addClass("mld-paused");
        } else
            $("body").removeClass("mld-paused");

        try {
            let actorId = game.user.getFlag("monks-little-details", "last-actor");
            if (actorId)
                MonksLittleDetails._lastActor = await fromUuid(actorId);
        } catch { }

        if (setting("compendium-additional") && game.settings.settings.has("core.collectionSortingModes")) {
            const modes = game.settings.get("core", "collectionSortingModes");
            if (modes && modes.CompendiumPacks == null) {
                game.settings.set("core", "collectionSortingModes", { ...modes, CompendiumPacks: "t" })
                    .catch(e => console.warn("monks-little-details | Could not set compendium sorting", e));
            }
        }

        $('body').toggleClass("change-windows", setting("window-css-changes"));
        $('body').toggleClass("change-chat", setting("chat-css-changes"));

        game.settings.settings.get("monks-little-details.find-my-token").default = !game.user.isGM;

        HUDChanges.ready();

        //remove notify
        $('#sidebar .tabs button[role="tab"]').off('click.monks-little-details').on('click.monks-little-details', function (event) {
            let pip = $(event.currentTarget).siblings(".notification-pip");
            pip.removeClass("active");
            $(event.currentTarget).removeClass("highlight"); 
        });

        if (game.MonksCombatDetails && game.settings.get("monks-little-details", "show-notify")) {
            game.MonksCombatDetails.combatNotify = () => {
                if (ui.sidebar.tabGroups.primary != "combat") {
                    if (setting("highlight-notify"))
                        $('#sidebar .tabs [data-tab="combat"]').addClass("highlight");
                    else
                        $('#sidebar .tabs [data-tab="combat"] + .notification-pip').addClass("active");
                }
            }
        }
    }

    static registerHotKeys() {
        game.keybindings.register('monks-little-details', 'movement-key', {
            name: 'MonksLittleDetails.movement-key.name',
            hint: 'MonksLittleDetails.movement-key.hint',
            editable: [{ key: 'KeyM' }],
            restricted: true,
        });

        game.keybindings.register('monks-little-details', 'release-targets', {
            name: 'MonksLittleDetails.release-targets.name',
            editable: [{ key: "KeyT", modifiers: [foundry.helpers.interaction.KeyboardManager.MODIFIER_KEYS?.ALT]}],
            restricted: false,
            onDown: () => {
                for (let t of game.user.targets) {
                    t.setTarget(false, { user: game.user, releaseOthers: false, groupSelection: true });
                }
            },
        });

        if (game.settings.get("monks-little-details", "key-swap-tool")) {
            let layers = [
                { name: "Token Layer", tool: 'tokens', def: "KeyG", restricted: false },
                { name: "Measure Layer", tool: 'templates', restricted: false },
                { name: "Tile Layer", tool: 'tiles', def: "KeyH", restricted: true },
                { name: "Drawing Layer", tool: 'drawings', restricted: false },
                { name: "Wall Layer", tool: 'walls', restricted: true },
                { name: "Lighting Layer", tool: 'lighting', def: "KeyJ", restricted: true },
                { name: "Sound Layer", tool: 'sounds', def: "KeyK", restricted: true },
                { name: "Region Layer", tool: 'regions', restricted: true },
                { name: "Note Layer", tool: 'notes', restricted: false }
            ];
            if (game.modules.get("enhanced-terrain-layer")?.active)
                layers.push({ name: i18n("MonksLittleDetails.TerrainLayer"), tool: 'terrain', def: "KeyL", restricted: true });

            layers.map(l => {
                game.keybindings.register('monks-little-details', `swap-${l.tool}-control`, {
                    name: `Quick show ${l.name}`,
                    editable: (l.def ? [{ key: l.def }] : []),
                    restricted: l.restricted,
                    onDown: () => { MonksLittleDetails.swapTool(l.tool, true); },
                    onUp: () => { MonksLittleDetails.releaseTool(); }
                });
                game.keybindings.register('monks-little-details', `change-${l.tool}-control`, {
                    name: `Change to ${l.name}`,
                    editable: (l.def ? [{ key: l.def, modifiers: [foundry.helpers.interaction.KeyboardManager.MODIFIER_KEYS?.SHIFT] }] : []),
                    restricted: l.restricted,
                    onDown: () => { MonksLittleDetails.swapTool(l.tool, false); },
                });
            });
        }
    }

    static swapTool(controlName, quick = true) {
        let control = ui.controls.control;
        if (control && control.name != controlName && MonksLittleDetails.switchTool == undefined) {
            if (quick !== false) //e?.shiftKey
                MonksLittleDetails.switchTool = { control: control, tool: control.activeTool };
            let newcontrol = ui.controls.controls[controlName];
            if (newcontrol != undefined) {
                (canvas[newcontrol.layer] || canvas[controlName])?.activate?.();
            }
        }
    }

    static releaseTool() {
        if (MonksLittleDetails.switchTool != undefined) {
            if (MonksLittleDetails.switchTool.control) {
                (canvas[MonksLittleDetails.switchTool.control.layer] || canvas[MonksLittleDetails.switchTool.control.name])?.activate?.();
            }
            delete MonksLittleDetails.switchTool;
        }
    }

    static injectCSS() {
        let innerHTML = '';
        let style = document.createElement("style");
        style.id = "monks-css-changes";
        if (setting("core-css-changes")) {
            innerHTML += `

.directory:not(.compendium-sidebar) .directory-list .directory-item > i.fa-user {
    font-size: 40px;
    width: 40px;
}

#file-picker ul.thumbs img {
    object-fit: contain !important;
    object-position: center !important;
}

.control-icon.active > img {
    filter: sepia(100%) saturate(2000%) hue-rotate(-50deg);
}

.control-icon.active > i {
    color: #ffc163;
    opacity: 0.7;
}

.control-icon.active:hover > i {
    opacity:1;
}

#context-menu li.context-item{
    text-align: left;
}

#controls ol.control-tools .has-notes::after {
    color: #bc8c4a;
}

#controls ol.control-tools .has-notes::before {
    color: #bc8c4a;
}

#controls ol.control-tools li.active .has-notes::before,
#controls ol.control-tools li:hover .has-notes::before {
    color: #ffc163;
}
`;

        }


        var r = document.querySelector(':root');
        r.style.setProperty('--sidebar-padding', `${setting("directory-padding")}px`);
        const rgb = foundry.utils.Color.from(setting("pause-border-colour")).rgb;
        r.style.setProperty('--pause-border-color', `${rgb[0] * 255}, ${rgb[1] * 255}, ${rgb[2] * 255}`);

        style.innerHTML = innerHTML;
        if (innerHTML != '')
            document.querySelector("head").appendChild(style);
    }

    static getMoveKey() {
        let keys = game.keybindings.bindings.get("monks-little-details.movement-key");
        if (!keys || keys.length == 0)
            return;

        return keys[0].key;
    }

    static async moveTokens(event) {
        let moveKey = MonksLittleDetails.getMoveKey();

        if (game.user.isGM && moveKey && game.keyboard.downKeys.has(moveKey) && canvas.ready && !MonksLittleDetails.movingToken) {
            let tokens = canvas.tokens.controlled.map(t => t.document);
            if (!tokens.length && MonksLittleDetails._selectedTokens?.tokens)
                tokens = MonksLittleDetails._selectedTokens.tokens;
            tokens = tokens.filter(token => token.parent?.id === canvas.scene?.id);
            if (tokens.length > 0) {
                const pos = event.getLocalPosition?.(canvas.app.stage) ?? event.data?.getLocalPosition?.(canvas.app.stage);
                if (!pos) return;
                const dimensions = canvas.scene.dimensions;
                const gs = dimensions.size;
                const rect = dimensions.sceneRect ?? dimensions.rect;
                const gridless = canvas.scene.grid.type === CONST.GRID_TYPES.GRIDLESS;
                const snap = (value, origin) => gridless ? value : origin + Math.floor((value - origin) / gs) * gs;
                pos.x = snap(pos.x, rect.x);
                pos.y = snap(pos.y, rect.y);

                let mid = {
                    x: tokens[0].x,
                    y: tokens[0].y
                };
                for (let i = 1; i < tokens.length; i++) {
                    mid.x += tokens[i].x;
                    mid.y += tokens[i].y;
                }
                mid.x = (mid.x / tokens.length);
                mid.y = (mid.y / tokens.length);

                let updates = [];
                let operation = {
                    movement: {},
                    pack: null,
                    parent: canvas.scene,
                    animate: false,
                    bypass: true,
                    isPaste: true
                };
                for (let i = 0; i < tokens.length; i++) {
                    let offset = { x: tokens[i].x - mid.x, y: tokens[i].y - mid.y };
                    let pt = { x: pos.x + offset.x, y: pos.y + offset.y };
                    //let shift = { x: Math.floor(((tokens[i].width * gs) / 2) / gs) * gs, y: Math.floor(((tokens[i].height * gs) / 2) / gs) * gs };
                    //pt = { x: pt.x - shift.x, y: pt.y - shift.y };
                    pt.x = snap(pt.x, rect.x);
                    pt.y = snap(pt.y, rect.y);
                    const maxX = Math.max(rect.x, rect.x + rect.width - (tokens[i].object?.w ?? tokens[i].width * gs));
                    const maxY = Math.max(rect.y, rect.y + rect.height - (tokens[i].object?.h ?? tokens[i].height * gs));
                    pt.x = Math.max(rect.x, Math.min(pt.x, maxX));
                    pt.y = Math.max(rect.y, Math.min(pt.y, maxY));

                    //t.update({ x: px[0], y: px[1] }, { animate: false });
                    updates.push({ _id: tokens[i].id });
                    operation.movement[tokens[i].id] = {
                        constrainOptions: { ignoreWalls: true, ignoreCost: true },
                        waypoints: [{ x: pt.x, y: pt.y }]
                    };
                }
                if (updates.length) {
                    operation.updates = updates;
                    MonksLittleDetails.movingToken = true;
                    try {
                        await canvas.scene.updateEmbeddedDocuments("Token", updates, operation);
                    } catch (e) {
                        console.error("monks-little-details | Token movement failed", e);
                    } finally {
                        MonksLittleDetails.movingToken = false;
                    }
                }
            }
        }
    }

    static rgbToHex(r, g, b) {
        var componentToHex = function (c) {
            var hex = c.toString(16);
            return hex.length == 1 ? "0" + hex : hex;
        }
        return "#" + componentToHex(r) + componentToHex(g) + componentToHex(b);
    }

    static createPixelArray(imgData, pixelCount, quality) {
        const pixels = imgData;
        const pixelArray = [];

        for (let i = 0, offset, r, g, b, a; i < pixelCount; i = i + quality) {
            offset = i * 4;
            r = pixels[offset + 0];
            g = pixels[offset + 1];
            b = pixels[offset + 2];
            a = pixels[offset + 3];

            // If pixel is mostly opaque and not white
            if (typeof a === 'undefined' || a >= 125) {
                if (!(r > 250 && g > 250 && b > 250)) {
                    pixelArray.push([r, g, b]);
                }
            }
        }
        return pixelArray;
    }

    static async getPalette(src, element, ctrl, fn) {
        if (!src || !canvas?.app?.renderer) { $(element).remove(); return; }
        let sprite, tex;
        try {
            const texture = await foundry.canvas.loadTexture(src);
            if (!texture?.width || !texture?.height || !$(element).get(0)?.isConnected) return;
            // Sample a small render target rather than allocating a second full-size map texture.
            const scale = Math.min(1, 512 / Math.max(texture.width, texture.height));
            const width = Math.max(1, Math.round(texture.width * scale));
            const height = Math.max(1, Math.round(texture.height * scale));
            sprite = new PIXI.Sprite(texture);
            sprite.width = width;
            sprite.height = height;
            tex = PIXI.RenderTexture.create({ width, height });
            canvas.app.renderer.render(sprite, { renderTexture: tex });
            const pixels = canvas.app.renderer.extract.pixels(tex);
            const pixelArray = MonksLittleDetails.createPixelArray(pixels, width * height, 10);
            if (!pixelArray.length) { $(element).remove(); return; }
            const palette = MMCQ.quantize(pixelArray, 5)?.palette() ?? [];
            $(element).empty();
            for (const [r, g, b] of palette) {
                const hexCode = MonksLittleDetails.rgbToHex(r, g, b);
                $(element).append($('<div>').addClass('background-palette').attr('title', hexCode)
                    .css({ backgroundColor: hexCode }).on('click', (event) => {
                        event.stopPropagation();
                        fn.call(MonksLittleDetails, hexCode, ctrl, element);
                    }));
            }
        } catch (e) {
            console.warn("monks-little-details | Could not extract palette", e);
            $(element).remove();
        } finally {
            tex?.destroy(true);
            sprite?.destroy();
        }
    }

    static async updateSceneBackground(hexCode, ctrl, element) {
        $(element).remove();
        $("input", ctrl).val(hexCode).get(0)?.dispatchEvent(new Event('change', { bubbles: true }));
    }

    static async updatePlayerColour(hexCode, ctrl, element) {
        $(element).remove();
        $('input', ctrl).val(hexCode).get(0)?.dispatchEvent(new Event('change', { bubbles: true }));
    }

    static isDefeated(token) {
        return !!(token && (token.combatant?.defeated || token.actor?.statuses?.has(CONFIG.specialStatusEffects.DEFEATED) || (CONFIG.controlIcons.defeated && token.document?.overlayEffect === CONFIG.controlIcons.defeated)));
    }

    static showUpdateImages() {
        new UpdateImages().render(true);
    }
}
    

Hooks.once('init', MonksLittleDetails.init);
Hooks.on("ready", MonksLittleDetails.ready);

Hooks.on("canvasReady", () => {
    canvas.stage.off("mousedown", MonksLittleDetails.moveTokens);
    canvas.stage.on("mousedown", MonksLittleDetails.moveTokens);    //move all tokens while holding down m
});
Hooks.on("canvasTearDown", () => {
    canvas.stage?.off("mousedown", MonksLittleDetails.moveTokens);
    delete MonksLittleDetails._selectedTokens;
    MonksLittleDetails.clearDarknessProgress();
});

Hooks.on('renderSceneConfig', async (app, html, options) => {
    if (game.settings.get("monks-little-details", 'scene-palette')) {
        let backgroundColor = $('color-picker[name="backgroundColor"]', html);
        backgroundColor.css({ position: 'relative' });
        $('<button>').attr('type', 'button').html('<i class="fas fa-palette"></i>').on('click', function (e) {
            let element = $(this).siblings('.background-palette-container');
            if (element.length == 0) {
                element = $('<div>').addClass('background-palette-container flexrow').insertAfter(this);
                MonksLittleDetails.getPalette(MonksLittleDetails.getImagePath(app.document), element, backgroundColor, MonksLittleDetails.updateSceneBackground);
            } else {
                element.remove();
            }
            e.preventDefault();
            e.stopPropagation();
        }).appendTo(backgroundColor);

        $(html).off("click.mldPalette").on("click.mldPalette", () => { $('.background-palette-container', html).remove(); });
    }

    app.setPosition({ height: 'auto' });
});

Hooks.on('renderUserConfig', async (app, html, options) => {
    if (game.settings.get("monks-little-details", 'scene-palette') && app.document.avatar) {
        MonksLittleDetails.currentUser = app.document;

        let playerColor = $(`color-picker[name="color"]`, app.element);
        playerColor.css({ position: 'relative' });
        $('<button>').attr('type', 'button').html('<i class="fas fa-palette"></i>').on('click', function (e) {
            let element = $(this).siblings('.background-palette-container');
            if (element.length == 0) {
                element = $('<div>').addClass('background-palette-container flexrow').insertAfter(this);
                let avatar = $(`file-picker[name="avatar"] input`, app.element).val();
                MonksLittleDetails.getPalette(avatar, element, playerColor, MonksLittleDetails.updatePlayerColour);
            } else {
                element.remove();
            }
            e.preventDefault();
            e.stopPropagation();
        }).appendTo(playerColor);
    }

    $(app.element).off("click.mldPalette").on("click.mldPalette", () => { $('.background-palette-container', app.element).remove(); });

    app.setPosition({ height: 'auto' });
});

Hooks.on("renderSettingsConfig", (app, html, data) => {
    $(".mld-warning, .mld-settings-group", html).remove();
    $('<p>').addClass('mld-warning').append('<i class="fas fa-circle-question"></i> Where have all of my features gone? ').append($('<a>').html("Click here").on("click", () => { ModuleWarning.show(); })).insertBefore($('[name="monks-little-details.alter-hud"]', html).parents('div.form-group:first'));
    $('<div>').addClass('form-group group-header mld-settings-group').html(i18n("MonksLittleDetails.SystemChanges")).insertBefore($('[name="monks-little-details.alter-hud"]', html).parents('div.form-group:first'));
    $('<div>').addClass('form-group group-header mld-settings-group').html(i18n("MonksLittleDetails.AddedFeatures")).insertBefore($('[name="monks-little-details.scene-palette"]', html).parents('div.form-group:first'));

    let pauseBorder = $('input[name="monks-little-details.pause-border-colour"]', html).val();
    if (pauseBorder != undefined) {
        pauseBorder = pauseBorder.slice(0, 7);
        if (pauseBorder && !pauseBorder.startsWith("#")) {
            pauseBorder = "#" + pauseBorder;
        }
        let pauseColour = $(`<color-picker style="flex: 0 0 140px;" value="${pauseBorder}" name="monks-little-details.pause-border-colour">`);
        $('input[name="monks-little-details.pause-border-colour"]', html).replaceWith(pauseColour);
    }
});

Hooks.on("renderCompendium", (compendium, html, data) => {
    if (setting('compendium-view-artwork')) {
        if (compendium.collection.documentName == 'Scene') {
            $(html).find('li.directory-item a').each((idx, elem) => {
                $(elem).wrap($('<div class="directory-item-container"></div>').click(async (ev) => {
                    ev.preventDefault();
                    const { entryId } = ev.currentTarget.closest("[data-entry-id]").dataset;
                    const document = compendium.collection.get(entryId) ?? await compendium.collection.getDocument(entryId);
                    document.sheet.render(true);
                })).after($('<i class="fa-solid fa-image"></i>').click(ev => {
                    ev.preventDefault();
                    ev.cancelBubble = true;
                    if (ev.stopPropagation)
                        ev.stopPropagation();

                    const { entryId } = ev.currentTarget.closest('[data-entry-id]').dataset;
                    compendium.collection.getDocument(entryId).then(entry => {
                        let img = MonksLittleDetails.getImagePath(entry);
                        if (img) {
                            if (foundry.helpers.media.VideoHelper.hasVideoExtension(img))
                                foundry.helpers.media.ImageHelper.createThumbnail(img, { width: entry.width, height: entry.height }).then(img => {
                                    new foundry.applications.apps.ImagePopout({
                                        window: {
                                            title: entry.name
                                        },
                                        src: img.thumb,
                                        shareable: true,
                                        uuid: entry.uuid
                                    }).render(true);
                                });
                            else {
                                new foundry.applications.apps.ImagePopout({
                                    window: {
                                        title: entry.name,
                                    },
                                    src: img,
                                    shareable: true,
                                    uuid: entry.uuid
                                }).render(true);
                            }
                        } else {
                            ev.currentTarget.parentElement.click();
                        }
                    });
                }));
            });
        }
    }
    /*
    if (compendium.entity == 'Playlist') {
        compendium._onEntry = async (entryId) => {
            //for the playlist I want to expand the directory structure
            let li = $('li[data-entry-id="' + entryId + '"]', compendium.element);
            let dir = $('.play-list-sounds', li);
            if (dir.length == 0) {
                dir = $('<ol>').addClass('play-list-sounds').appendTo(li);
                const entity = await compendium.getEntity(entryId);
                $(entity.sounds).each(function () {
                    let sound = this;
                    $('<li>').addClass('play-sound').html(this.name).appendTo(dir).on('click', $.proxy((sound, entity, li, ev)=>{
                        if (sound != undefined) {
                            //let path = li.attr('data-sound-path');
                            if (compendium.currentsound != undefined) {
                                if (compendium.currentsound.sound.playing) {
                                    compendium.currentsound.sound.playing = false;
                                    compendium.currentsound.audio.stop();
                                }
                            }
                            if (compendium.currentsound == undefined || compendium.currentsound.sound.path != sound.path) {
                                sound.playing = true;
                                let audio = foundry.audio.AudioHelper.play({ src: sound.path });
                                compendium.currentsound = {
                                    sound: sound,
                                    audio: audio
                                };
                            }
                        }
                    }, compendium, sound, entity, li));
                });

                new DragDrop({
                    dragSelector: ".play-list-sounds .play-sound",
                    dropSelector: "#playlists .directory-list .directory-item.playlist",
                    callbacks: {
                        dragstart: (ev) => {
                            ev.preventDefault();
                            log('play sound drag start', ev);
                             },
                        dragover: (ev) => {
                            ev.preventDefault();
                            log('play sound drag over', ev);
                             },
                        drop: (ev) => {
                            ev.preventDefault();
                            log('play sound drag drop', ev);
                             }
                    }
                }).bind(dir[0]);
            }
            dir.hide().slideDown(200);
        }
    }*/
});

Hooks.on("preUpdateToken", (document, update, options, userId) => {
    let moveKey = MonksLittleDetails.getMoveKey();

    if ((update.x != undefined || update.y != undefined) && game.user.isGM && moveKey && game.keyboard.downKeys.has(moveKey)) {
        options.animate = false;
        options.bypass = true;
    }
});

Hooks.on("getSceneControlButtons", (controls) => {
    if (setting("find-my-token")) {
        let tokenControls = controls["tokens"];
        if (!tokenControls?.tools) return;
        tokenControls.tools["findtoken"] = {
            name: "findtoken",
            title: "MonksLittleDetails.FindMyToken",
            icon: "fas fa-users-viewfinder",
            onChange: async (event, toggled) => {
                //Find token
                let tokens = canvas.tokens.ownedTokens;
                if (tokens.length == 0) return;

                let lastTime = game.user.getFlag('monks-little-details', 'findTime');
                let lastIdx = (lastTime == undefined || (Date.now() - lastTime) > 2000 ? 0 : game.user.getFlag('monks-little-details', 'findIdx') || 0);

                if (lastIdx >= tokens.length)
                    lastIdx = 0;

                let token = tokens[lastIdx];
                if (!token) return;

                canvas.animatePan({ x: token.x, y: token.y });
                token.control({ releaseOthers: true });

                lastIdx = (lastIdx + 1) % tokens.length;
                await game.user.setFlag('monks-little-details', 'findTime', Date.now());
                await game.user.setFlag('monks-little-details', 'findIdx', lastIdx);
            },
            button: true
        };
    }
});


/*
Hooks.on('renderAmbientSoundConfig', (app, html, data) => {
    $('<div>')
        .addClass('form-group')
        .append($('<label>').html('Repeat Delay'))
        .append($('<div>').addClass('form-fields').append($('<input>').attr('type', 'number').attr('name', 'flags.monks-little-details.loop-delay').attr('step', '1').val(app.document.getFlag('monks-little-details', 'loop-delay'))))
        .append($('<p>').addClass('hint').html('Specify the time between loops, set to -1 to have this play only once'))
        .insertBefore($('button[name="submit"]', html));
})*/

Hooks.on("renderActorSheetV2", (sheet) => {
    MonksLittleDetails._lastActor = sheet.document;
    if (game.user.getFlag("monks-little-details", "last-actor") !== sheet.document.uuid)
        game.user.setFlag("monks-little-details", "last-actor", sheet.document.uuid);
})

Hooks.on("getFolderContextOptions", (app, entries) => {
    entries.splice(4, 0, {
        name: "FOLDER.Clear",
        icon: '<i class="fas fa-folder"></i>',
        condition: game.user.isGM,
        callback: header => {
            const li = header.parentElement;
            const folder = game.folders.get(li.dataset.folderId);
            if (folder) {
                return foundry.applications.api.DialogV2.confirm({
                    window: {
                        title: `${i18n("FOLDER.Clear")} ${folder.name}`,
                    },
                    position: {
                        top: Math.min(li.offsetTop, window.innerHeight - 350),
                        left: window.innerWidth - 720,
                        width: 400
                    },
                    content: `<h4>${game.i18n.localize("AreYouSure")}</h4><p>${i18n("MonksLittleDetails.ClearWarning")}</p>`,
                    yes: {
                        callback: () => {
                            // Delete contained Documents
                            const deleteDocumentIds = [];
                            for (let d of folder.documentCollection) {
                                if (d.folder?.id !== folder.id) continue;
                                deleteDocumentIds.push(d.id);
                            }
                            if (deleteDocumentIds.length) {
                                const cls = getDocumentClass(folder.type);
                                return cls.deleteDocuments(deleteDocumentIds);
                            }
                        }
                    }
                });
            }
        }
    });
});

Hooks.on('renderModuleManagement', (app, html, data) => {
    if (setting("module-management-changes")) {
        const requires = new Map();

        let scrollToView = function (ev) {
            const module = ev.currentTarget.textContent.trim();
            let div = $(`.package[data-module-id="${module}"]`, html);
            if (div.length) {
                div[0].scrollIntoView({ behavior: "smooth" });
            }
        }

        const modules = Array.from(data?.modules ?? []);
        const byId = new Map(modules.map(mod => [mod.id, mod]));
        $(".mld-supported-by", html).remove();
        for (const mod of modules) {
            const deps = new Set(Array.from(mod.relationships?.requires ?? [], dep => dep.id).filter(Boolean));
            if (!deps.size) continue;
            for (const id of deps) {
                if (!requires.has(id)) requires.set(id, new Set());
                requires.get(id).add(mod.id);
            }
            $(`.package[data-module-id="${mod.id}"] .package-metadata .tag`, html).each(function () {
                const id = this.textContent.trim();
                if (!deps.has(id)) return;
                const dep = byId.get(id);
                $(this).removeClass("success info danger").addClass(dep ? (dep.active ? "success" : "info") : "danger")
                    .off("click.mldDepends").on("click.mldDepends", scrollToView);
            });
        }
        for (const [req, values] of requires) {
            const li = $('<li>').addClass("mld-supported-by")
                .appendTo($(`.package[data-module-id="${req}"] .package-metadata`, html));
            li.append($("<strong>").text("Supports:"));
            for (const val of values) {
                li.append($("<span>").addClass("tag warning").text(val).on("click", scrollToView));
            }
        }
    }
});

Hooks.on("getActorContextOptions", (app, entries) => {
    if (game.system.id == "dnd5e") {
        entries.push({
            name: "Transform into this Actor",
            icon: '<i class="fas fa-random"></i>',
            condition: li => {
                if (canvas.tokens.controlled.length == 0 && (game.user.isGM || !game.user.character)) return false;
                const actor = app.collection?.get(li.dataset.entryId) ?? game.actors.get(li.dataset.entryId);
                const canPolymorph = game.user.isGM || (actor?.isOwner && game.user.can("TOKEN_CREATE") && game.settings.get("dnd5e", "allowPolymorphing"));
                return canPolymorph;
            },
            callback: async (li) => {
                let from;
                if (app.collection instanceof foundry.documents.collections.CompendiumCollection)
                    from = await app.collection.getDocument(li.dataset.entryId);
                else
                    from = app.collection.get(li.dataset.entryId);

                if (!from) return;

                let actors = canvas.tokens.controlled.map(t => t.actor);

                if (actors.length == 0 && !game.user.isGM)
                    actors = [game.user.character];

                for (let actor of actors) {
                    if (typeof actor?.sheet?._onDropActor === "function")
                        await actor.sheet._onDropActor({ preventDefault: () => { }, target: { closest: () => false } }, from);
                }
            }
        });
    }
});

Hooks.on("renderFilePicker", (app, html, data) => {
    if (setting("add-quicklinks")) {
        $(app.element).addClass("use-quicklinks");
        const form = app.form ?? (html.matches?.("form") ? html : html.querySelector?.("form"));
        if (form) {
            $(form).off("submit.mldQuicklinks").on("submit.mldQuicklinks", () => {
                if (!setting("add-quicklinks")) return;
                const file = form.querySelector('[name="file"]')?.value;
                if (!file) return;
                const idx = file.lastIndexOf("/");
                MonksLittleDetails.addQuickLink(idx >= 0 ? file.slice(0, idx) : "");
            });
        }
        if ($('button.quick-links', html).length || !$('input[name="target"]', html).length)
            return;

        let quicklinks = game.user.getFlag("monks-little-details", "quicklinks") || [];

        let list = $('<ul>').addClass('quick-links-list');
        list[0].app = app;

        MonksLittleDetails.buildQuickLinks(quicklinks, list);
        const currentFolder = app.result?.target ?? $('input[name="target"]', html).val();
        let link = quicklinks.find(q => q.target === currentFolder);

        $(html).off("click.mldQuicklinks").on("click.mldQuicklinks", function () { list.removeClass("open"); });

        $('input[name="target"]', html)
            .css({ "padding-left": "25px" })
            .before(
                $("<button>")
                    .attr("type", "button")
                    .attr("data-tooltip", "Add to quicklinks")
                    .addClass("quick-link-input-button")
                    .append($("<i>").addClass(`fa-star ${link?.favorite ? "fa-solid" : "fa-regular"}`))
                    .click(function (ev) {
                        let target = $('input[name="target"]', html).val();
                        let quicklinks = foundry.utils.duplicate(game.user.getFlag("monks-little-details", "quicklinks") || []);
                        let link = quicklinks.find(q => q.target == target);
                        if (link) {
                            MonksLittleDetails.toggleFavorite(target, ev);
                        } else {
                            MonksLittleDetails.addQuickLink(target, true);
                        }

                        ev.preventDefault();
                        ev.stopPropagation();
                        $('input[name="target"]', html).focus();
                    })
            )
            .after(
                $("<button>")
                    .attr("type", "button")
                    .addClass("quick-links")
                    .append($("<i>").addClass("fas fa-caret-down"))
                    .click(function (ev) {
                        //$('.quick-links-list', html).removeClass('open');
                        list.toggleClass('open');
                        ev.preventDefault();
                        ev.stopPropagation();
                    })
            )
            .after(list);
        $('input[name="target"]', html).parent().css({ position: "relative" });
    }

    if (setting("remove-favorites")) {
        $(".set-favorite", html).closest(".form-group").remove();
    }
});

Hooks.on("renderDocumentDirectory", (app, html, data) => {
    let parseTree = (node) => {
        for (let child of node.children ?? []) {
            if (child.folder?.color) {
                $(`.directory-item.folder[data-folder-id="${child.folder.id}"] > .subdirectory`, html).css("border-bottom-color", child.folder.color);
            }
            parseTree(child);
        }
    }
    if (data?.tree)
        parseTree(data.tree);
});

Hooks.on("pauseGame", (state) => {
    if (setting("pause-border")) {
        $("body").toggleClass("mld-paused", state && $('#board').length > 0);
    }
});

Hooks.on("renderChatMessageHTML", (message, html, context) => {
    const timestamp = message?.timestamp ?? context?.message?.timestamp;
    if (timestamp == null) return;
    const date = new Date(timestamp);
    if (!Number.isFinite(date.getTime())) return;
    for (const element of html.querySelectorAll(".message-timestamp")) {
        element.title = date.toLocaleString();
    }
});

Hooks.on("renderMainMenu", (app, html, data, options) => {
    $("#menu").off("click.mldMenu").on("click.mldMenu", (ev) => {
        if (ui.menu.rendered) {
            ui.menu.toggle();
        }
    });
});

Hooks.on("changeSidebarTab", (tab) => {
    if (tab?.tabName && game.user.getFlag("monks-little-details", "sidebar-tab") !== tab.tabName)
        game.user.setFlag("monks-little-details", "sidebar-tab", tab.tabName);
});

Hooks.on("collapseSidebar", (app, collapse) => {
    if (game.user.getFlag("monks-little-details", "sidebar-expanded") !== app.expanded)
        game.user.setFlag("monks-little-details", "sidebar-expanded", app.expanded);
});
