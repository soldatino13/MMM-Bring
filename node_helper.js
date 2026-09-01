/* MagicMirror Module: MMM-Bring — node_helper.js
 *
 * Backend: owns the poll cycle (self-rescheduling), caches the last good payload,
 * handles mutations. Frontend sends config once and is a pure display.
 * Fork by Dr. Ralf Korell — original by David Werth.
 *
 * # Modified: 2026-07-06 21:41 - v2.0.0: backend-driven polling + cache + batch mutate.
 * # Modified: 2026-07-06 22:44 - QA: guard mutate before client init; prevent overlapping polls.
 * # Modified: 2026-07-06 23:06 - QA2: pendingPoll flag (no dropped refresh); validate updateInterval.
 * # Modified: 2026-08-31 - MUTATE_FAILED notification (frontend rollback of its optimistic
 *   update) and GET_CATALOG/CATALOG_DATA for the built-in add-item modal.
 * # Modified: 2026-09-01 - confirming re-poll after a mutation and a REFRESH_NOW handler,
 *   so an eventually-consistent API cannot bounce the frontend's optimistic state back.
 * # Modified: 2026-09-01 - two-tier polling: a cheap signature probe every `fastInterval`
 *   seconds triggers a full poll as soon as the list changes. Edits made in the phone app
 *   used to sit invisible until the next `updateInterval` tick (a whole minute or more).
 */

const NodeHelper = require("node_helper");
const BringClient = require("./BringClient");

const MINUTE = 60 * 1000;
const SECOND = 1000;
const DEFAULT_UPDATE_INTERVAL_MIN = 15;
const DEFAULT_FAST_INTERVAL_SEC = 10;
const MIN_FAST_INTERVAL_SEC = 3; // floor: the probe is cheap, but not free
const RETRY_INTERVAL = 1 * MINUTE; // after a failed cycle, retry sooner than a full interval
const PROBE_RETRY = 30 * SECOND; // a failed probe backs off; the full poll is the safety net
// The Bring API is eventually consistent: the poll fired right after a mutation still returns
// the pre-mutation list often enough to matter. One confirming poll shortly after settles it,
// instead of leaving the frontend's optimistic state unconfirmed until the next full interval.
const CONFIRM_DELAY = 4 * SECOND;

module.exports = NodeHelper.create({
    start() {
        this.config = null;
        this.client = null;
        this.lists = [];
        this.lastPayload = null;
        this.pollTimer = null;
        this.probeTimer = null;
        this.polling = false;
        this.probing = false;
        this.pendingPoll = false;
        this.lastSignature = null;
    },

    stop() {
        if (this.pollTimer) clearTimeout(this.pollTimer);
        if (this.probeTimer) clearTimeout(this.probeTimer);
        this.pollTimer = null;
        this.probeTimer = null;
    },

    socketNotificationReceived(notification, payload) {
        if (notification === "START_BRING_POLL") {
            const listChanged = this.config && this.config.listName !== payload.listName;
            this.config = payload;
            if (!this.client) {
                this.client = new BringClient(payload, this.path);
                // warm the catalog cache once at start; a later GET_CATALOG joins this fetch
                this.client.getCatalogArticles(payload.locale).catch(() => { /* logged on demand */ });
                this.poll();
            } else {
                // browser reload / list switch: serve cache instantly, then refresh now
                if (listChanged) this.lastSignature = null; // the old list's signature says nothing about the new one
                if (this.lastPayload && !listChanged) this.sendSocketNotification("LIST_DATA", this.lastPayload);
                this.pollNow();
            }
        } else if (notification === "BRING_MUTATE") {
            this.mutate(payload);
        } else if (notification === "GET_CATALOG") {
            this.sendCatalog(payload && payload.locale);
        } else if (notification === "REFRESH_NOW") {
            // frontend still sees its optimistic state contradicted by the last payload
            if (this.client) this.pollNow();
        }
    },

    // Article catalog for the add-item modal. Public locale files, no auth; BringClient
    // caches them, so every request after the first is answered straight from the cache.
    async sendCatalog(locale) {
        if (!this.client) return;
        try {
            const articles = await this.client.getCatalogArticles(locale || this.config.locale);
            this.sendSocketNotification("CATALOG_DATA", { articles });
        } catch (e) {
            console.error("MMM-Bring: catalog fetch failed:", e.message);
        }
    },

    intervalMs() {
        const min = Number(this.config && this.config.updateInterval);
        return (Number.isFinite(min) && min > 0 ? min : DEFAULT_UPDATE_INTERVAL_MIN) * MINUTE;
    },

    // 0 (or anything unusable) switches the probe off and leaves plain interval polling.
    probeIntervalMs() {
        const raw = this.config && this.config.fastInterval;
        if (raw === 0 || raw === false) return 0;
        const sec = Number(raw);
        if (!Number.isFinite(sec) || sec <= 0) return DEFAULT_FAST_INTERVAL_SEC * SECOND;
        return Math.max(sec, MIN_FAST_INTERVAL_SEC) * SECOND;
    },

    listId() {
        return (this.lastPayload && this.lastPayload.currentList && this.lastPayload.currentList.uuid)
            || this.client.resolveListId(this.config.listName);
    },

    schedule(delay) {
        if (this.pollTimer) clearTimeout(this.pollTimer);
        this.pollTimer = setTimeout(() => this.poll(), delay);
    },

    scheduleProbe(delay) {
        if (this.probeTimer) clearTimeout(this.probeTimer);
        const wait = delay || this.probeIntervalMs();
        if (!wait) return; // probing disabled
        this.probeTimer = setTimeout(() => this.probe(), wait);
    },

    pollNow() {
        if (this.pollTimer) clearTimeout(this.pollTimer);
        return this.poll();
    },

    // Cheap change detector: one request against the bare list endpoint. Only a changed
    // signature costs a full poll, so this can run every few seconds where getListModel()
    // (three requests + catalog join) could not.
    async probe() {
        if (this.probing || this.polling || !this.client) {
            this.scheduleProbe();
            return;
        }
        this.probing = true;
        let changed = false;
        let delay = 0; // 0 = the regular probe interval
        try {
            const signature = await this.client.getListSignature(this.listId());
            changed = this.lastSignature !== null && signature !== this.lastSignature;
            this.lastSignature = signature;
        } catch (e) {
            console.error("MMM-Bring: change probe failed:", e.message);
            delay = PROBE_RETRY;
        } finally {
            this.probing = false;
        }
        // poll() reschedules both timers on its way out, so only schedule here when we don't poll
        if (changed) this.pollNow();
        else this.scheduleProbe(delay);
    },

    async poll() {
        if (this.polling) {
            // a cycle is already running — remember that a fresh refresh was requested
            this.pendingPoll = true;
            return;
        }
        this.polling = true;
        let ok = false;
        try {
            this.lists = await this.client.getLists();
            const currentList = await this.client.getListModel(this.config.listName);
            this.lastPayload = { lists: this.lists, currentList };
            // the probe compares against what this payload showed, so it does not
            // immediately re-report the change the full poll has just delivered
            this.lastSignature = BringClient.listSignature(currentList.purchase, currentList.recently);
            this.sendSocketNotification("LIST_DATA", this.lastPayload);
            ok = true;
        } catch (e) {
            // keep last good payload — never blank the display on a transient error
            console.error("MMM-Bring: poll failed:", e.message);
        } finally {
            this.polling = false;
            if (this.pendingPoll) {
                this.pendingPoll = false;
                this.pollNow(); // a refresh was requested mid-cycle (e.g. after a mutation) — run it now
            } else {
                this.schedule(ok ? this.intervalMs() : RETRY_INTERVAL);
                this.scheduleProbe();
            }
        }
    },

    async mutate(payload) {
        if (!this.client) return; // a mutation cannot arrive before the first START_BRING_POLL, but guard anyway
        try {
            const listId = this.listId();
            await this.client.mutate(listId, {
                itemId: payload.itemId,
                spec: payload.spec || "",
                uuid: payload.uuid,
                markPurchased: payload.markPurchased
            });
            // reflect the change immediately, then verify once more — poll() reschedules the
            // regular interval on its way out, so the confirming poll is queued after it
            await this.pollNow();
            this.schedule(CONFIRM_DELAY);
        } catch (e) {
            console.error("MMM-Bring: mutate failed:", e.message);
            // hand the item back so the frontend can undo its optimistic update
            this.sendSocketNotification("MUTATE_FAILED", { item: payload, error: e.message });
        }
    }
});
