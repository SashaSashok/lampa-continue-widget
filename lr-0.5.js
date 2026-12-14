// Lampa Resume — webOS, built-in HTML5 player, standard TorrServer streams
(function (w, d) {
    'use strict';
    var version = '0.5';
    function notifyVersion(L, text) {
        var shown = false;
        function show() {
            if (shown || !L.Noty || !L.Noty.show) return;
            shown = true;
            L.Noty.show(text);
        }
        if (w.appready) show();
        else {
            L.Listener.follow('app', function (e) { if (e.type === 'ready') show(); });
            w.setTimeout(show, 4500);
        }
    }
    function init() {
        var L = w.Lampa, $ = w.jQuery || w.$;
        if (!L || !L.Listener || !L.Player || !$ || !$.event) return;
        if (w.lgTorrentResume) {
            if (w.lgTorrentResumeVersion !== version)
                notifyVersion(L, 'Lampa Resume v' + version + ' не запущен. Отключите прежнюю версию.');
            return;
        }
        w.lgTorrentResume = true;
        var storage = 'lg_resume_v2', card, session, pending, bypass, manualUntil = 0;
        function key(m) {
            return m && m.id ? [m.source || '', m.first_air_date || m.original_name || m.media_type === 'tv' ? 'tv' : 'movie', m.id].join('|') : '';
        }
        function records() {
            try { return JSON.parse(w.localStorage.getItem(storage) || '[]'); }
            catch (e) { return []; }
        }
        function find(k) {
            var a = records();
            for (var i = 0; i < a.length; i++) if (a[i].k === k) return a[i];
        }
        function save(r) {
            try {
                var a = records().filter(function (x) { return x.k !== r.k; });
                if (r.time > 0) a.unshift(r);
                w.localStorage.setItem(storage, JSON.stringify(a.slice(0, 100)));
            } catch (e) {}
        }
        function stream(url) {
            var m = /^https?:\/\/[^?#]+?\/stream\/([^?#]*)\?([^#]+)/i.exec(url || '');
            if (!m) return;
            var h = /(?:^|&)link=([a-f0-9]{40})(?:&|$)/i.exec(m[2]);
            var i = /(?:^|&)index=(\d+)(?:&|$)/.exec(m[2]);
            if (h && i) return {hash:h[1].toLowerCase(),index:+i[1]};
        }
        // Keep only public tracker endpoints, never account URLs or query strings.
        var magnets = {};
        // Learn source metadata only from ordinary TorrServer playback.
        var nativeSource = {}, resuming = false;
        function sourceFields(obj, hash) {
            var fields = {};
            ['torrent','torrserver','torserver','is_torrent','isTorrent','from','source','type','player_type','torrent_hash','torrentHash'].forEach(function (name) {
                var value = obj && obj[name];
                if (typeof value === 'boolean' || value === hash ||
                    (typeof value === 'string' && /^(torrent|torrents|torr?server)$/i.test(value)))
                    fields[name] = value;
            });
            return fields;
        }
        var play = L.Player.play;
        try {
            L.Player.play = function (item) {
                if (!resuming && item && typeof item.url === 'string') {
                    var src = stream(item.url);
                    if (src) nativeSource[src.hash] = sourceFields(item,src.hash);
                }
                return play.apply(this,arguments);
            };
        } catch (ignore) {}

        function publicTrackers(uri) {
            var out = [];
            String(uri || '').split('&').forEach(function (part) {
                if (part.slice(0,3) !== 'tr=' || out.length >= 12) return;
                try {
                    var tr = decodeURIComponent(part.slice(3));
                    if (/^(udp|https?):\/\/[a-z0-9.-]+(:\d+)?(\/announce)?\/?$/i.test(tr))
                        out.push('&tr=' + encodeURIComponent(tr));
                } catch (ignore) {}
            });
            return out.join('');
        }
        var api = L.Torserver;
        if (api && typeof api.hash === 'function') {
            var original = api.hash;
            api.hash = function (o) {
                var obj = o && (o.object || o);
                var uri = obj && (obj.MagnetUri || obj.Link || obj.link);
                var match = /[?&]xt=urn:btih:([a-f0-9]{40})(?:&|$)/i.exec(uri || '');
                if (match) magnets[match[1].toLowerCase()] = publicTrackers(uri);
                return original.apply(this, arguments);
            };
        }
        function identity(r) {
            return r.hash + ':' + r.index;
        }
        function serverSettings() {
            if (!L.Storage) return '';
            var str = ['torrserver_url','torrserver_url_two','torrserver_use_link'].map(function (k) {
                return L.Storage.get(k,'');
            }).join('|'), h = 0;
            for (var i = 0; i < str.length; i++) h = ((h * 31) + str.charCodeAt(i)) | 0;
            return h;
        }
        function current() {
            var a = L.Activity.active();
            if (!a || !/^(full|torrents)$/.test(a.component)) return '';
            if (a.component === 'full' && card) return card.k;
            var m = a.movie || a.card;
            if (card && (!m || !m.id || m.id === card.movie.id)) return card.k;
            return key(m);
        }
        function track(e) {
            var v = e.target;
            if (!v || v.tagName !== 'VIDEO') return;
            var r = stream(v.currentSrc || v.src);
            if (!r) return;
            var id = identity(r), k;
            if (!session || session.v !== v || session.id !== id || e.type === 'loadedmetadata') {
                k = pending && pending.id === id ? pending.k : current();
                if (!k && session && session.r.hash === r.hash) k = session.r.k;
                if (!k) return;
                r.k = k;
                var prev = find(k);
                r.native = nativeSource[r.hash] || (prev && prev.hash === r.hash && prev.native) || {};
                r.trackers = magnets[r.hash] || (prev && prev.hash === r.hash && prev.trackers) || '';
                r.server = serverSettings();
                session = {v:v,id:id,r:r,last:0};
            }
            r = session.r;
            if (pending && pending.id === id) {
                if (v.readyState < 1) return;
                if (Math.abs(v.currentTime - pending.time) > 2) {
                    if (pending.attempts++ < 4) {
                        try { v.currentTime = pending.time; } catch (err) {}
                        return;
                    }
                    if (v.seeking) return;
                }
                pending = null;
            }
            if (e.type === 'ended') { r.time = 0; save(r); session = null; return; }
            if (v.seeking || !(v.currentTime > 0) || e.type === 'loadedmetadata') return;
            if (e.type === 'timeupdate' && Date.now() - session.last < 4000) return;
            session.last = Date.now();
            r.time = Math.floor(v.currentTime);
            if (r.time) save(r);
        }
        ['loadedmetadata','playing','timeupdate','seeked','pause','ended'].forEach(function (name) {
            d.addEventListener(name, track, true);
        });
        function normal(el, event) {
            bypass = true;
            try { $(el).trigger(event); } finally { bypass = false; }
        }
        var busy = null;
        function resume(el, event, r) {
            if (busy) return;
            var ticket = busy = {}, timer = w.setTimeout(fallback, 60000);
            var added = false;
            function poll() {
                if (ticket !== busy) return;
                if (!valid()) return finish();
                try { L.Torserver.files(r.hash,ready,retry); }
                catch (err) { fallback(); }
            }
            function retry() {
                if (ticket !== busy) return;
                if (!added) return fallback();
                w.setTimeout(poll, 1200);
            }
            function valid() {
                return d.contains(el) && current() === r.k && card && card.k === r.k &&
                    r.server === serverSettings();
            }
            function finish() {
                w.clearTimeout(timer);
                busy = null;
            }
            function fallback() {
                if (ticket !== busy) return;
                finish();
                pending = null;
                if (valid()) normal(el,event);
            }
            function ready(data) {
                if (ticket !== busy) return;
                if (!valid()) return finish();
                var files = data && (data.file_stats || data);
                if (!Array.isArray(files) || !files.length) return retry();
                var selected, list = [];
                try {
                    files.forEach(function (f) {
                        if (!f.path || !/^\d+$/.test(f.id)) return;
                        if (+f.id !== r.index && !/\.(mkv|mp4|avi|m4v|mov|ts|webm)$/i.test(f.path)) return;
                        var link = L.Torserver.stream(f.path,r.hash,+f.id).replace(/&preload(?=&|$)/,'&play');
                        var parsed = stream(link);
                        if (!parsed || parsed.hash !== r.hash || parsed.index !== +f.id) return;
                        var item = {url:link,title:f.path.split('/').pop(),movie:card.movie,torrent:true};
                        var fields = sourceFields(nativeSource[r.hash] || r.native,r.hash);
                        Object.keys(fields).forEach(function (name) { item[name] = fields[name]; });
                        if (+f.id === r.index) selected = item;
                        list.push(item);
                    });
                    if (!selected) return fallback();
                    pending = {id:identity(r),k:r.k,time:r.time,attempts:0};
                    resuming = true;
                    try { L.Player.play(selected); }
                    finally { resuming = false; }
                } catch (err) { return fallback(); }
                finish();
                if (L.Player.playlist) L.Player.playlist(list);
            }
            if (typeof L.Torserver.hash !== 'function') return poll();
            var magnet = 'magnet:?xt=urn:btih:' + r.hash + publicTrackers(r.trackers);
            var movie = card.movie, title = movie.title || movie.name || '';
            var obj = {MagnetUri:magnet,Link:magnet,link:magnet,title:title,Title:title,
                poster:'',movie:movie,category:movie.original_name || movie.first_air_date ? 'tv' : 'movie'};
            obj.object = {MagnetUri:magnet,Link:magnet,Title:title,title:title};
            if (L.Noty && L.Noty.show) L.Noty.show('Подключаем раздачу…');
            try {
                L.Torserver.hash(obj,function (result) {
                    if (ticket !== busy) return;
                    var h = typeof result === 'string' ? result : result && result.hash;
                    if (h && String(h).toLowerCase() !== r.hash) return fallback();
                    added = true;
                    poll();
                },poll);
            }
            catch (err) { fallback(); }
        }
        L.Listener.follow('full', function (e) {
            if (e.type !== 'complite' && e.type !== 'complete') return;
            var m = e.data && e.data.movie;
            if (!key(m)) return;
            card = {movie:m,k:key(m)};
            var root = $(e.object.activity.render());
            var buttons = root.find('.full-start__button, .full-start-new__button, .view--torrent, .view--play');
            var exact = buttons.filter(function () { return $.trim($(this).text()).toLowerCase() === 'смотреть'; });
            (exact.length ? exact : buttons.filter('.view--torrent')).each(function () {
                if (!this.lgResumeKey) $(this).on('hover:long.lgResume hover:enter.lgResume', function () {});
                this.lgResumeKey = key(m);
            });
        });
        ['hover:enter','hover:long','click'].forEach(function (name) {
            var hook = $.event.special[name] || ($.event.special[name] = {});
            var old = hook.preDispatch;
            hook.preDispatch = function (ev) {
                if (old && old.apply(this, arguments) === false) return false;
                if (bypass || !this.lgResumeKey || !card || this.lgResumeKey !== card.k) return;
                var r = find(card.k);
                if (!r || r.server !== serverSettings() || current() !== r.k || !/^[a-f0-9]{40}$/.test(r.hash) ||
                    !L.Torserver || !L.Torserver.files || !L.Torserver.stream) return;
                ev.preventDefault();
                ev.stopImmediatePropagation();
                if (name === 'hover:long') {
                    busy = pending = null;
                    manualUntil = Date.now() + 700;
                    normal(this,'hover:enter');
                } else if (Date.now() >= manualUntil) resume(this,name,r);
                return false;
            };
        });
        w.lgTorrentResumeVersion = version;
        notifyVersion(L, 'Lampa Resume v' + version + ' загружен');
    }
    if (w.Lampa && w.Lampa.Listener && w.Lampa.Player) init();
    else {
        var timer = setInterval(function () {
            if (w.Lampa && w.Lampa.Player) { clearInterval(timer); init(); }
        }, 500);
    }
})(window, document);
