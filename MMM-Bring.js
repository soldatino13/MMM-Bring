/* MagicMirror Module: MMM-Bring — MMM-Bring.js (frontend)
 *
 * Pure display: sends its config once and renders whatever the backend delivers.
 * Fork by Dr. Ralf Korell — original by David Werth.
 *
 * # Modified: 2026-07-06 21:41 - v2.0.0: pure-display frontend, useSections render, batch mutate.
 * # Modified: 2026-07-06 22:44 - QA: register dropdown-close listener once (no leak); list names via textContent.
 * # Modified: 2026-07-06 23:06 - QA2: set background via style.backgroundColor; strict equality.
 * # Modified: 2026-07-07 10:28 - v2.1.0: showCount title indicator; customTitle count now follows showCount.
 *
 * --- Local modifications (Marco) -------------------------------------------
 * # Modified: 2026-07-26 - Port of the soldatino13 fork customizations:
 *   1) module stays visible on an empty list when useKeyboard is on (add button
 *      remains reachable on a touch mirror),
 *   2) placeholder text for the empty list (config emptyListText / i18n EMPTY_LIST),
 *   3) dropdown arrow U+2BC6 -> U+25BC (renders reliably in the mirror font).
 * # Modified: 2026-08-31 - optimistic UI on item clicks (local move + pending mark,
 *   rollback on MUTATE_FAILED) and a built-in add-item modal with catalog
 *   suggestions, replacing the MMM-Keyboard notification round trip.
 * # Modified: 2026-09-01 - suggestion matching: symmetric ß/ss handling; the modal now
 *   opens pre-filled (recently bought first) so it is usable without a keyboard.
 * ---------------------------------------------------------------------------
 */
/*jshint esversion: 6 */

// A pending item is un-marked at the latest after this long, so a lost LIST_DATA
// (e.g. the confirming poll failed) can never leave a card permanently untappable.
const BRING_PENDING_TIMEOUT = 15 * 1000;
// Suggestion rows shown in the add-item modal.
const BRING_MAX_SUGGESTIONS = 8;

Module.register("MMM-Bring", {

    defaults: {
        email: "",
        password: "",
        updateInterval: 15,
        listName: undefined,
        showListName: true,
        activeItemColor: "#EE524F",
        latestItemColor: "#4FABA2",
        showLatestItems: false,
        maxItems: 0,
        maxLatestItems: 0,
        locale: "de-DE",
        useKeyboard: false,
        customTitle: undefined,
        listDropdown: true,
        // "off" = raw list, "on" = sort by section (no headers), "show" = grouped with headers
        useSections: "on",
        // show a count indicator in the title only when the purchase list is truncated (total > maxItems)
        showCount: true,
        // LOCAL: text shown when the purchase list is empty; null = use the EMPTY_LIST translation
        emptyListText: null
    },

    getStyles: function () {
        return [this.file('css/styles.css')];
    },

    // LOCAL: needed so this.translate("EMPTY_LIST") resolves. Keys missing in a
    // language file fall back to en.json.
    getTranslations: function () {
        return {
            en: "translations/en.json",
            de: "translations/de.json",
            es: "translations/es.json",
            fr: "translations/fr.json",
            hu: "translations/hu.json",
            it: "translations/it.json",
            nb: "translations/nb.json",
            nl: "translations/nl.json",
            pl: "translations/pl.json",
            pt: "translations/pt.json",
            ru: "translations/ru.json",
            sv: "translations/sv.json",
            tr: "translations/tr.json"
        };
    },

    start: function () {
        this.currentList = null;
        this.lists = [];
        // in-flight optimistic mutations, keyed by localKeyOf(item)
        this.pendingOps = {};
        // article catalog for the add-item modal's suggestion list
        this.catalogArticles = [];
        this.modalOverlay = null;
        this.modalInput = null;
        this.modalSuggestions = null;
        this.sendSocketNotification("START_BRING_POLL", this.config);
        this.sendSocketNotification("GET_CATALOG", {locale: this.config.locale});
        // Close the list dropdown on any outside click. Registered ONCE here — attaching this
        // inside getDom() would add a new listener on every re-render (leak).
        document.addEventListener("click", (event) => {
            if (!event.target.matches(".bring-titleBtn")) {
                const dropDown = document.getElementById("bring-dropItems");
                if (dropDown && dropDown.classList.contains("show")) {
                    dropDown.classList.remove("show");
                }
            }
        });
    },

    createDropDown: function (suffix) {
        const drop = document.createElement("div");
        drop.className = "bring-dropdown-title";
        const titleBtn = document.createElement("input");
        titleBtn.setAttribute("type", "button");
        titleBtn.className = "bring-titleBtn bright";
        titleBtn.value = this.config.listName + (suffix || "") + " ▼";  // LOCAL: was \u2BC6
        titleBtn.addEventListener("click", function () {
            document.getElementById("bring-dropItems").classList.toggle("show");
        });
        const dropList = document.createElement("div");
        dropList.id = "bring-dropList";
        const dropItems = document.createElement("div");
        dropItems.id = "bring-dropItems";
        var self = this;
        for (var i = 0; i < this.lists.length; i++) {
            var dropItem = document.createElement("div");
            dropItem.className = "bring-dropItem";
            dropItem.textContent = this.lists[i].name;
            dropItem.addEventListener("click", function () {
                self.config.listName = this.textContent;
                self.sendSocketNotification("START_BRING_POLL", self.config);
            });
            dropItems.appendChild(dropItem);
        }
        dropList.appendChild(dropItems);
        drop.appendChild(titleBtn);
        drop.appendChild(dropList);
        return drop;
    },

    // Build a single item card. `markPurchased` = what a click means for THIS item.
    buildItemEl: function (item, color, markPurchased) {
        const el = document.createElement("div");
        // pending = a mutation for this item is in flight; CSS dims it and blocks the tap
        el.className = "bring-list-item-content" + (item.pending ? " bring-item-pending" : "");
        el.style.backgroundColor = color;
        el.onclick = () => this.itemClicked(item, markPurchased);

        const upperPartContainer = document.createElement("div");
        upperPartContainer.className = "bring-list-item-upper-part-container";
        const imageContainer = document.createElement("div");
        imageContainer.className = "bring-list-item-image-container";
        const image = document.createElement("img");
        image.src = item.imageSrc;
        imageContainer.appendChild(image);
        upperPartContainer.appendChild(imageContainer);
        el.appendChild(upperPartContainer);

        const itemTextContainer = document.createElement("div");
        itemTextContainer.className = "bring-list-item-text-container";
        const itemName = document.createElement("span");
        itemName.className = "bring-list-item-name";
        itemName.innerText = item.name;
        itemTextContainer.appendChild(itemName);
        const itemSpec = document.createElement("span");
        itemSpec.className = "bring-list-item-specification-label";
        itemSpec.innerText = item.specification;
        itemTextContainer.appendChild(itemSpec);
        el.appendChild(itemTextContainer);

        return el;
    },

    buildAddButton: function () {
        const bringListAdd = document.createElement("div");
        bringListAdd.className = "bring-list-item-add";
        bringListAdd.innerHTML = "+";
        bringListAdd.onclick = () => this.openAddModal();
        return bringListAdd;
    },

    getDom: function () {
        // hide when there is nothing to show.
        // LOCAL: with useKeyboard on we keep rendering even on an empty list, otherwise
        // the add button disappears and the list is unreachable from the mirror.
        if (!this.currentList ||
            ((!this.currentList.purchase || this.currentList.purchase.length === 0) &&
                !this.config.showLatestItems && !this.config.useKeyboard)) {
            return document.createElement("span");
        }

        const container = document.createElement("div");
        container.className = "bring-list-container bring-" + this.data.position;

        // Count indicator — shown once, only when the purchase list is truncated (total > maxItems).
        // Attached to the highest available title (customTitle > list title); standalone otherwise.
        const total = (this.currentList.purchase || []).length;
        const truncated = this.config.maxItems !== 0 && total > this.config.maxItems;
        const showInd = this.config.showCount && truncated;
        const suffix = showInd ? " (" + total + ")" : "";
        let titleTaken = false;

        if (!!this.config.customTitle) {
            const headerElem = document.createElement("header");
            headerElem.className = "module-header";
            headerElem.innerText = this.config.customTitle + suffix;
            container.appendChild(headerElem);
            titleTaken = true;
        }

        if (this.config.showListName && this.currentList && this.currentList.name) {
            const listSuffix = titleTaken ? "" : suffix;
            if (this.config.listDropdown && (!!this.lists && this.lists.length > 1)) {
                const dropTitle = this.createDropDown(listSuffix);
                container.appendChild(dropTitle);
            } else {
                const title = document.createElement("h3");
                title.innerText = this.config.listName + listSuffix;
                container.appendChild(title);
            }
        } else if (!this.config.customTitle && showInd) {
            // no title present but the list is truncated → standalone indicator
            const title = document.createElement("h3");
            title.innerText = "...[" + this.config.maxItems + "/" + total + "]";
            container.appendChild(title);
        }

        // --- Purchase area ---
        this.renderPurchase(container);

        // --- Recently bought area (unchanged behaviour) ---
        if (this.config.showLatestItems && this.currentList && this.currentList.recently) {
            const bringListRecent = document.createElement("div");
            bringListRecent.className = "bring-list";
            let max = this.currentList.recently.length;
            if (this.config.maxLatestItems !== 0 && max > this.config.maxLatestItems) {
                max = this.config.maxLatestItems;
            }
            for (let i = 0; i < max; i++) {
                bringListRecent.appendChild(
                    this.buildItemEl(this.currentList.recently[i], this.config.latestItemColor, false));
            }
            container.appendChild(bringListRecent);
        }

        return container;
    },

    renderPurchase: function (container) {
        const mode = this.config.useSections;
        const limit = (items) => {
            if (this.config.maxItems !== 0 && items.length > this.config.maxItems) {
                return items.slice(0, this.config.maxItems);
            }
            return items;
        };

        let lastList = null;

        if (mode === "show" && this.currentList.sections && this.currentList.sections.length) {
            // grouped: one header + one .bring-list per section, capped over the total
            let remaining = this.config.maxItems === 0 ? Infinity : this.config.maxItems;
            for (const section of this.currentList.sections) {
                if (remaining <= 0) break;
                const header = document.createElement("div");
                header.className = "bring-section-header";
                header.innerText = section.name;
                container.appendChild(header);

                const listEl = document.createElement("div");
                listEl.className = "bring-list";
                for (const item of section.items) {
                    if (remaining <= 0) break;
                    listEl.appendChild(this.buildItemEl(item, this.config.activeItemColor, true));
                    remaining--;
                }
                container.appendChild(listEl);
                lastList = listEl;
            }
        } else {
            // flat: "on" uses the section-sorted order, "off" the raw order
            const source = (mode === "on" && this.currentList.purchaseSorted)
                ? this.currentList.purchaseSorted
                : (this.currentList.purchase || []);
            const items = limit(source);
            const listEl = document.createElement("div");
            listEl.className = "bring-list";
            // LOCAL: placeholder so the empty list reads as empty rather than broken
            if (items.length === 0) {
                const placeholder = document.createElement("div");
                placeholder.className = "bring-empty-placeholder";
                placeholder.innerText = this.config.emptyListText || this.translate("EMPTY_LIST");
                listEl.appendChild(placeholder);
            }
            for (const item of items) {
                listEl.appendChild(this.buildItemEl(item, this.config.activeItemColor, true));
            }
            container.appendChild(listEl);
            lastList = listEl;
        }

        if (this.config.useKeyboard && lastList) {
            lastList.appendChild(this.buildAddButton());
        }
    },

    // --- add-item modal (replaces the MMM-Keyboard round trip) ---------------
    // Lives directly under document.body, NOT inside getDom(): updateDom() replaces the
    // module DOM on every refresh and would otherwise rip the open modal out mid-typing.

    openAddModal: function () {
        if (!this.config.useKeyboard || this.modalOverlay) return;

        const overlay = document.createElement("div");
        overlay.className = "bring-modal-overlay";
        overlay.addEventListener("click", (event) => {
            if (event.target === overlay) this.closeAddModal(); // only a click beside the dialog closes
        });

        const modal = document.createElement("div");
        modal.className = "bring-modal";

        const closeBtn = document.createElement("button");
        closeBtn.className = "bring-modal-close";
        closeBtn.setAttribute("type", "button");
        closeBtn.innerHTML = "&times;";
        closeBtn.addEventListener("click", () => this.closeAddModal());
        modal.appendChild(closeBtn);

        const input = document.createElement("input");
        input.className = "bring-modal-input";
        input.setAttribute("type", "text");
        input.setAttribute("autocomplete", "off");
        input.setAttribute("autocorrect", "off");
        input.setAttribute("spellcheck", "false");
        input.placeholder = this.translate("ADD_ITEM");
        input.addEventListener("input", () => this.renderSuggestions(input.value));
        input.addEventListener("keydown", (event) => {
            if (event.key === "Escape") {
                this.closeAddModal();
                return;
            }
            if (event.key !== "Enter") return;
            const raw = input.value.trim();
            if (!raw) {
                this.closeAddModal(); // Enter on an empty field = cancel
                return;
            }
            // free text, no suggestion picked -> add it as a custom article
            this.addItem(raw.charAt(0).toUpperCase() + raw.substring(1));
        });
        modal.appendChild(input);

        const suggestions = document.createElement("div");
        suggestions.className = "bring-modal-suggestions";
        modal.appendChild(suggestions);

        overlay.appendChild(modal);
        document.body.appendChild(overlay);
        this.modalOverlay = overlay;
        this.modalInput = input;
        this.modalSuggestions = suggestions;
        this.renderSuggestions(""); // open pre-filled instead of blank
        input.focus();
    },

    closeAddModal: function () {
        if (!this.modalOverlay) return;
        this.modalOverlay.remove();
        this.modalOverlay = null;
        this.modalInput = null;
        this.modalSuggestions = null;
    },

    renderSuggestions: function (term) {
        if (!this.modalSuggestions) return;
        this.modalSuggestions.textContent = "";
        for (const article of this.matchArticles(term)) {
            const row = document.createElement("div");
            row.className = "bring-suggestion-item";
            row.textContent = article.name;
            // the canonical itemId is what the API keys on — never the localized name
            row.addEventListener("click", () => this.addItem(article.itemId));
            this.modalSuggestions.appendChild(row);
        }
    },

    // Case- and umlaut-insensitive "contains" match over the catalog: prefix hits
    // first, then infix hits, capped at BRING_MAX_SUGGESTIONS rows.
    matchArticles: function (term) {
        const needle = this.normalizeTerm(term);
        if (!needle) return this.defaultSuggestions();
        const hits = [];
        for (const article of this.catalogArticles) {
            const pos = (article.norm || this.normalizeTerm(article.name)).indexOf(needle);
            if (pos !== -1) hits.push({pos: pos, article: article});
        }
        hits.sort((a, b) => a.pos - b.pos || a.article.name.localeCompare(b.article.name));
        return hits.slice(0, BRING_MAX_SUGGESTIONS).map((hit) => hit.article);
    },

    // An empty field has nothing to filter on, so the modal opens pre-filled: recently
    // bought items first (the likely re-buys), topped up from the head of the catalog.
    // This is what makes the modal usable by touch alone - without it a mirror with no
    // hardware keyboard gets an empty dialog and nothing to tap.
    defaultSuggestions: function () {
        const rows = [];
        const seen = new Set();
        const push = (itemId, name) => {
            if (seen.has(itemId)) return;
            seen.add(itemId);
            rows.push({itemId: itemId, name: name});
        };
        for (const item of ((this.currentList && this.currentList.recently) || [])) {
            push(item.itemId, item.name);
            if (rows.length >= BRING_MAX_SUGGESTIONS) return rows;
        }
        for (const article of this.catalogArticles) {
            push(article.itemId, article.name);
            if (rows.length >= BRING_MAX_SUGGESTIONS) break;
        }
        return rows;
    },

    normalizeTerm: function (value) {
        return String(value || "").toLowerCase().trim() // a field holding only blanks counts as empty
            .replace(/\u00e4/g, "a").replace(/\u00f6/g, "o").replace(/\u00fc/g, "u").replace(/\u00df/g, "ss")
            .normalize("NFD").replace(/[\u0300-\u036f]/g, "") // strip remaining diacritics (e/è/é ...)
            // "ss" -> "s" AFTER the ß expansion, so all three spellings of an article meet in the
            // middle: "Soße", "Sosse" and "Sose" all normalize to "sose". Without this the ß rule
            // is one-way and a keyboard without ß never finds the article.
            .replace(/ss/g, "s");
    },

    // A brand-new item uses the same backend call as a click on a "recently" card:
    // markPurchased: false = TO_PURCHASE = "put it on the buy list".
    addItem: function (itemId) {
        this.sendSocketNotification("BRING_MUTATE", {itemId: itemId, spec: "", markPurchased: false});
        this.closeAddModal();
    },

    socketNotificationReceived: function (notification, payload) {
        if (notification === "LIST_DATA") {
            // fresh server truth replaces the local model -> every optimistic op is settled
            const hadPending = this.clearAllPending();
            this.currentList = payload.currentList;
            this.lists = payload.lists;
            if (!this.config.listName && this.currentList) {
                this.config.listName = this.currentList.name;
            }
            // no fade when this payload just confirms what the user already sees
            this.updateDom(hadPending ? 0 : 1000);
        } else if (notification === "CATALOG_DATA") {
            // normalize once here — matchArticles() runs on every keystroke
            this.catalogArticles = ((payload && payload.articles) || []).map((article) => ({
                itemId: article.itemId,
                name: article.name,
                norm: this.normalizeTerm(article.name)
            }));
        } else if (notification === "MUTATE_FAILED") {
            const failed = payload && payload.item;
            if (!failed) return;
            const rec = this.clearPending(failed.uuid || ("id:" + failed.itemId));
            if (!rec) return; // not ours (another module instance, or already settled by a poll)
            this.rollbackLocally(rec);
            this.updateDom(0);
        }
    },

    notificationReceived: function (notification) {
        if (notification === "HIDE_SHIPPING") {
            this.hide(1000, {lockString: "LOCKEDBYMODULE"});
        } else if (notification === "SHOW_SHIPPING") {
            this.show(1000, {lockString: "LOCKEDBYMODULE"});
        }
    },

    // markPurchased: true  = item is on the buy-list, a click marks it bought (TO_RECENTLY)
    //                false = item is in "recently", a click puts it back on the list (TO_PURCHASE)
    itemClicked: function (item, markPurchased) {
        if (item.pending) return; // CSS already swallows the tap; guard against a stray call

        // Optimistic UI: move the item locally and repaint NOW. The backend still needs
        // two roundtrips (mutate + poll) before LIST_DATA confirms it.
        if (this.currentList) {
            const key = this.localKeyOf(item);
            const rec = {removed: [], added: [], item: null, timer: null};
            const moved = this.detachItemLocally(key, rec) || item;
            moved.pending = true;
            this.attachItemLocally(moved, markPurchased, rec);
            rec.item = moved;
            rec.timer = setTimeout(() => {
                if (this.clearPending(key)) this.updateDom(0);
            }, BRING_PENDING_TIMEOUT);
            this.pendingOps[key] = rec;
            this.updateDom(0);
        }

        this.sendSocketNotification("BRING_MUTATE", {
            itemId: item.itemId,
            spec: item.specification || "",
            uuid: item.uuid,
            markPurchased: markPurchased
        });
    },

    // --- optimistic-UI bookkeeping -------------------------------------------

    // Stable identity across the local collections. Server items always carry a uuid;
    // items known by name only (a fresh add) fall back to the itemId.
    localKeyOf: function (item) {
        return item.uuid || ("id:" + item.itemId);
    },

    // Pull the item out of every local collection, recording where it sat so a failed
    // mutation can be undone without waiting for the next poll.
    detachItemLocally: function (key, rec) {
        const cur = this.currentList;
        let found = null;
        const pull = (arr) => {
            if (!Array.isArray(arr)) return null;
            const idx = arr.findIndex((it) => this.localKeyOf(it) === key);
            if (idx === -1) return null;
            const value = arr[idx];
            arr.splice(idx, 1);
            rec.removed.push({arr: arr, idx: idx, value: value});
            if (!found) found = value;
            return value;
        };

        pull(cur.purchase);
        pull(cur.purchaseSorted);
        pull(cur.recently);

        const sections = cur.sections || [];
        for (let i = sections.length - 1; i >= 0; i--) {
            if (!pull(sections[i].items)) continue;
            if (sections[i].items.length === 0) {
                // drop the emptied section so its header does not linger behind
                const section = sections[i];
                sections.splice(i, 1);
                rec.removed.push({arr: sections, idx: i, value: section});
            }
        }
        return found;
    },

    // Re-hang the item where the click implies it belongs.
    attachItemLocally: function (item, markPurchased, rec) {
        const cur = this.currentList;
        const add = (arr, value, atFront) => {
            if (!Array.isArray(arr)) return;
            if (atFront) arr.unshift(value); else arr.push(value);
            rec.added.push({arr: arr, value: value});
        };

        if (markPurchased) {
            add(cur.recently, item, true); // bought -> head of "recently"
            return;
        }

        // back on the buy list: keep it visible in all three render modes
        add(cur.purchase, item, false);
        add(cur.purchaseSorted, item, false);
        if (Array.isArray(cur.sections)) {
            let section = cur.sections.find((s) => s.sectionId === item.sectionId);
            if (!section) {
                section = {sectionId: item.sectionId, name: item.sectionId, items: []};
                cur.sections.push(section);
                rec.added.push({arr: cur.sections, value: section});
            }
            add(section.items, item, false);
        }
    },

    // Undo a recorded optimistic move (newest change first).
    rollbackLocally: function (rec) {
        for (let i = rec.added.length - 1; i >= 0; i--) {
            const entry = rec.added[i];
            const idx = entry.arr.indexOf(entry.value);
            if (idx !== -1) entry.arr.splice(idx, 1);
        }
        for (let i = rec.removed.length - 1; i >= 0; i--) {
            const entry = rec.removed[i];
            entry.arr.splice(Math.min(entry.idx, entry.arr.length), 0, entry.value);
        }
        if (rec.item) delete rec.item.pending;
    },

    // Settle one pending op: item keeps its optimistic place, only the mark goes.
    clearPending: function (key) {
        const rec = this.pendingOps[key];
        if (!rec) return null;
        if (rec.timer) clearTimeout(rec.timer);
        delete this.pendingOps[key];
        if (rec.item) delete rec.item.pending;
        return rec;
    },

    clearAllPending: function () {
        const keys = Object.keys(this.pendingOps);
        for (const key of keys) this.clearPending(key);
        return keys.length > 0;
    }

});
