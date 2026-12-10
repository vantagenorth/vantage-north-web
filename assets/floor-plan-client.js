// Optional floor plan upload, browser side. The checks here are only for quick feedback:
// /api/floor-plan checks everything again. The booking is created after payment, so the chosen
// file is kept in this browser (IndexedDB) across the payment redirect and sent from the
// confirmation page once the booking exists. Any failure here is a small note, never a blocker.
(function () {
    var MAX = 15 * 1024 * 1024;
    var MIME = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];
    var EXT = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic', heif: 'image/heif' };
    var DB = 'vn_floor_plans', STORE = 'files', MAX_AGE = 3 * 24 * 3600 * 1000;

    function typeOf(file) {
        if (file.type) return file.type.toLowerCase();
        var m = /\.([A-Za-z0-9]+)$/.exec(file.name || '');
        return (m && EXT[m[1].toLowerCase()]) || '';
    }

    // '' when fine, otherwise a message for the client.
    function check(file) {
        if (!file) return '';
        if (file.size === 0) return 'That file is empty.';
        if (file.size > MAX) return 'That file is over 15 MB.';
        if (MIME.indexOf(typeOf(file)) < 0) return 'Please choose a PDF or an image.';
        return '';
    }

    function open() {
        return new Promise(function (resolve, reject) {
            var req = indexedDB.open(DB, 1);
            req.onupgradeneeded = function () { req.result.createObjectStore(STORE); };
            req.onsuccess = function () { resolve(req.result); };
            req.onerror = function () { reject(req.error); };
        });
    }
    function run(mode, fn) {
        return open().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STORE, mode), out;
                tx.oncomplete = function () { db.close(); resolve(out && out.result); };
                tx.onerror = tx.onabort = function () { db.close(); reject(tx.error); };
                out = fn(tx.objectStore(STORE));
            });
        });
    }
    function forget(ref) {
        try { localStorage.removeItem('vn_fp_' + ref); } catch (e) {}
        return run('readwrite', function (s) { return s.delete(ref); }).catch(function () {});
    }
    function prune() {
        run('readwrite', function (s) {
            var cur = s.openCursor();
            cur.onsuccess = function () {
                var c = cur.result;
                if (!c) return;
                if (!c.value || Date.now() - c.value.savedAt > MAX_AGE) c.delete();
                c.continue();
            };
            return cur;
        }).catch(function () {});
    }

    // Call right after checkout returns the booking reference, before leaving for payment.
    // The flag is written first (synchronously) so the confirmation page can tell the client
    // when the file could not be kept.
    function stash(ref, file) {
        if (!file) return Promise.resolve();
        try { localStorage.setItem('vn_fp_' + ref, JSON.stringify({ name: file.name })); } catch (e) {}
        prune();
        return run('readwrite', function (s) {
            return s.put({ blob: file, name: file.name, type: typeOf(file), savedAt: Date.now() }, ref);
        }).catch(function () {});
    }

    function post(body) {
        return fetch('/api/floor-plan', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
            .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) throw new Error(j.error || 'failed'); return j; }); });
    }

    // Resolves { status: 'none' } (no file chosen), { status: 'attached', fileName } or { status: 'failed' }.
    // Never rejects.
    function attach(ref, token) {
        var flagged = false;
        try { flagged = Boolean(localStorage.getItem('vn_fp_' + ref)); } catch (e) {}
        if (!flagged) return Promise.resolve({ status: 'none' });
        var failed = { status: 'failed' };
        if (!token) return forget(ref).then(function () { return failed; });
        return run('readonly', function (s) { return s.get(ref); }).then(function (rec) {
            if (!rec || !rec.blob) return forget(ref).then(function () { return failed; });
            var file = rec.blob;
            var msg = check({ name: rec.name, size: file.size, type: rec.type });
            if (msg) return forget(ref).then(function () { return failed; });
            var base = { bookingReference: ref, token: token, fileName: rec.name };
            return post(Object.assign({ action: 'init', fileSize: file.size, mimeType: rec.type }, base)).then(function (init) {
                var form = new FormData();
                form.append('cacheControl', '3600');
                form.append('', new Blob([file], { type: rec.type }));
                return fetch(init.uploadUrl, { method: 'PUT', body: form }).then(function (r) {
                    if (!r.ok) throw new Error('upload');
                    return post(Object.assign({ action: 'complete', objectName: init.objectName }, base));
                });
            }).then(function (done) {
                return forget(ref).then(function () { return { status: 'attached', fileName: done.fileName }; });
            });
        }).catch(function () {
            return forget(ref).then(function () { return failed; });
        });
    }

    window.VNFloorPlan = { check: check, stash: stash, attach: attach, MAX: MAX };
})();
